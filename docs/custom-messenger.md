# Building a Custom Messenger

A **messenger** sends and receives messages between two participants. Penpal
provides messengers for windows, workers, and message ports. To use another
messaging API (the **transport**), write a messenger that connects it to Penpal.

Penpal handles the handshake that establishes the connection, runs the requested
methods, and matches replies to calls. Most messengers can simply forward
messages in both directions.

## Transport Requirements

- Messages must travel in both directions and arrive in the order each side
  sent them.
- If your transport can receive messages from multiple sources, your messenger
  must be able to determine whether a message came from the expected remote
  participant. For example, `WindowMessenger` checks the source window and its
  origin.
- The transport must preserve the values your application sends, including
  method arguments and return values. Support for transferring ownership of
  objects such as `ArrayBuffer`s is optional.
- If your transport requires asynchronous setup, the application should
  complete that setup before calling `connect()`. Penpal calls the messenger's
  `initialize()` method synchronously and sends its first handshake message
  immediately afterward. For example, if you're using a WebSocket, the
  application should wait for it to open before calling `connect()`.

## Building a Messenger

A messenger has three methods. `initialize()` starts listening, `sendMessage()`
sends a message, and `destroy()` cleans up.

Let's build a small version of Penpal's `PortMessenger`. A browser
`MessageChannel` gives us two connected ports. Sending a message on one port
fires a `message` event on the other. The messenger passes the event's `data`
to Penpal using `onMessage`.

Penpal's built-in messengers use classes, but any object that implements the
`Messenger` interface will work. In this example, we'll use a factory function.

```typescript
import type { Messenger } from 'penpal';

function createPortMessenger(port: MessagePort): Messenger {
  let stopListening: (() => void) | undefined;

  return {
    initialize({ onMessage }) {
      const handleMessage = (event: MessageEvent<unknown>) => {
        onMessage(event.data);
      };

      port.addEventListener('message', handleMessage);
      stopListening = () => port.removeEventListener('message', handleMessage);
      // With addEventListener(), start() enables delivery of queued messages.
      port.start();
    },

    sendMessage(message, transferables) {
      port.postMessage(message, transferables ?? []);
    },

    destroy() {
      stopListening?.();
      stopListening = undefined;
    },
  };
}
```

Penpal's built-in `PortMessenger` also releases its reference to the port when
`destroy()` is called and prevents subsequent attempts to send messages.

## Trying It Out

In a browser project with Penpal installed, add the following code to the same
TypeScript file. Both sides run on one page. The right side exposes `multiply`,
and the left side calls it through `remote`. You should see `12` in the console.

```typescript
import { connect } from 'penpal';

const { port1, port2 } = new MessageChannel();

const left = connect({
  messenger: createPortMessenger(port1),
  timeout: 5000,
});

const right = connect({
  messenger: createPortMessenger(port2),
  timeout: 5000,
  methods: {
    multiply(num1: number, num2: number) {
      return num1 * num2;
    },
  },
});

try {
  const [remote] = await Promise.all([left.promise, right.promise]);
  console.log(await remote.multiply(2, 6)); // 12
} finally {
  left.destroy();
  right.destroy();
  port1.close();
  port2.close();
}
```

## Messenger API

Create a new messenger for each call to `connect()`, even if you reuse the
transport. In TypeScript, use the [`Messenger` interface](../src/messengers/Messenger.ts)
to check your implementation.

### `initialize(options)`

Penpal calls `initialize()` once before starting the handshake. Register your
listeners synchronously. Penpal does not wait for a promise returned by
`initialize()` to resolve before sending its first handshake message.

| Option                         | When to use it                                                                                                                |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `onMessage(data)`              | Call this with each incoming payload, preserving the order in which messages are received.                                    |
| `isMessageForConnection(data)` | Check that a message belongs to this connection before acting on it. Skip this check if you only forward data to `onMessage`. |
| `onDisconnect` (optional)      | Call this if communication with the remote has permanently stopped, for example when a Node.js worker exits.                  |
| `log` (optional)               | Send debugging information to the logger the application supplied to `connect()`.                                             |

If setup fails, throw synchronously. Penpal rejects `connection.promise` with
a `PenpalError` whose code is `MESSENGER_INITIALIZATION_FAILED` and calls
`destroy()` to clean up any listeners or resources you already acquired.

Calling `onDisconnect?.()` closes the connection and rejects any pending method
calls. If the connection hasn't been established yet, Penpal rejects
`connection.promise` with a `CONNECTION_DESTROYED` error.

If you discover during `initialize()` that the remote has already stopped, call
`onDisconnect?.()` and return. Penpal will call `destroy()` on your messenger
immediately, before `initialize()` returns.

### `sendMessage(message, transferables?)`

Send the message unchanged, including during the handshake. If the transport
cannot send it, throw synchronously. Penpal does not await a promise returned
by `sendMessage()`, so a rejected promise won't report the failure to Penpal.

Forward any transfer list to the transport. If the transport doesn't support
transfers, throw when the list is nonempty. See
[Transferring Large Data](../README.md#transferring-large-data).

### `destroy()`

When the connection closes, Penpal calls `destroy()`. Remove any message and
disconnect listeners, clear stored callbacks, and release resources your
messenger owns. Cleanup must also work if `initialize()` failed partway through.

In the [custom port messenger example](#trying-it-out), the application creates
both ports. Each messenger's `destroy()` method removes its listener but leaves
the port open so the application can reuse it. Here, the application is done
with both ports, so it closes them in the `finally` block.

## When Should I Use `isMessageForConnection`?

If your messenger only forwards payloads, call `onMessage(data)` directly.
Penpal checks the namespace and channel before processing each message.

Use `isMessageForConnection(data)` when the messenger itself needs to act on a
message. For example,
[several connections can share a window](../README.md#parallel-connections).
Each messenger can receive messages for all of those connections. The check
keeps your messenger from acting on a message meant for another connection.

A `true` result narrows `data` to `Message` in TypeScript. The check covers
only the Penpal namespace and connection channel. If your transport accepts
messages from multiple senders, verify the sender before acting on the message
or passing it to `onMessage`. For example, `WindowMessenger` checks the source
window and its origin.

## Debugging

To log Penpal's activity, import `debug` from `penpal` and pass
`log: debug('left')` and `log: debug('right')` to the respective `connect()`
calls. Your messenger can add its own log entries with
`options.log?.('Listening for messages')`.
See [Debugging](../README.md#debugging).

## Reference Implementations

| Messenger                                                       | What to look for                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------ |
| [PortMessenger](../src/messengers/PortMessenger.ts)             | Forwarding payloads and removing listeners on a caller-owned port. |
| [NodeWorkerMessenger](../src/messengers/NodeWorkerMessenger.ts) | Calling `onDisconnect` when a worker exits.                        |
| [WindowMessenger](../src/messengers/WindowMessenger.ts)         | Checking the sender and matching messages to a connection.         |
| [WebWorkerMessenger](../src/messengers/WebWorkerMessenger.ts)   | Establishing a dedicated port during the handshake.                |
