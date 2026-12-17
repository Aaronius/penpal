import type { Message, PenpalTransferable } from '../types.js';
import PenpalError from '../PenpalError.js';
import type Messenger from './Messenger.js';
import type { InitializeMessengerOptions } from './Messenger.js';
import RpcPort from './RpcPort.js';

// Keep this structural so generated .d.ts files don't reference the DOM-only
// Window global. Penpal also supports worker-only projects, and those projects
// should be able to type-check the package without adding "dom" to tsconfig libs
// just because WindowMessenger is one of Penpal's exports.
type WindowLike = {
  postMessage: (
    message: unknown,
    options?: {
      targetOrigin?: string;
      transfer?: PenpalTransferable[];
    },
  ) => void;
};

type WindowMessengerOptions = {
  /**
   * The window with which the current window will communicate.
   */
  remoteWindow: WindowLike;
  /**
   * An array of strings or regular expressions defining to which origins
   * communication will be allowed. If not provided, communication will be
   * restricted to the origin of the current page. You may specify an allowed
   * origin of `*` to not restrict communication, but beware the risks of
   * doing so.
   */
  allowedOrigins?: (string | RegExp)[] | undefined;
};

/** Exchanges handshake messages with a window and uses a port for RPC. */
class WindowMessenger implements Messenger {
  readonly #remoteWindow: WindowLike;
  readonly #allowedOrigins: readonly (string | RegExp)[];
  #concreteRemoteOrigin: string | undefined;
  #options: InitializeMessengerOptions | undefined;
  readonly #rpcPort = new RpcPort((data) => this.#options?.onMessage(data));

  constructor({ remoteWindow, allowedOrigins }: WindowMessengerOptions) {
    if (!remoteWindow) {
      throw new PenpalError('INVALID_ARGUMENT', 'remoteWindow must be defined');
    }

    this.#remoteWindow = remoteWindow;
    this.#allowedOrigins = allowedOrigins?.length
      ? allowedOrigins
      : [window.origin];
  }

  initialize = (options: InitializeMessengerOptions): void => {
    this.#options = options;
    window.addEventListener('message', this.#handleMessageFromWindow);
  };

  sendMessage = (
    message: Message,
    transferables?: PenpalTransferable[],
  ): void => {
    if (message.type === 'SYN' || message.type === 'ACK1') {
      // It's safe to send the SYN message to any origin because it doesn't contain
      // anything sensitive. When Penpal receives a SYN message, the origin on
      // the message (which we call the concrete origin) is validated against the
      // configured allowed origins. All subsequent messages will be sent to the
      // concrete origin.
      // If you decide to change this, consider https://github.com/Aaronius/penpal/issues/103
      this.#remoteWindow.postMessage(message, {
        targetOrigin: message.type === 'SYN' ? '*' : this.#getTargetOrigin(),
        ...(transferables === undefined ? {} : { transfer: transferables }),
      });
      return;
    }

    if (message.type === 'ACK2') {
      const targetOrigin = this.#getTargetOrigin();
      this.#rpcPort.createAndTransfer((remotePort) => {
        this.#remoteWindow.postMessage(message, {
          targetOrigin,
          transfer: [remotePort, ...(transferables ?? [])],
        });
      });
      return;
    }

    this.#rpcPort.sendMessage(message, transferables);
  };

  destroy = (): void => {
    this.#options = undefined;
    this.#concreteRemoteOrigin = undefined;
    window.removeEventListener('message', this.#handleMessageFromWindow);
    this.#rpcPort.close();
  };

  #isAllowedOrigin(origin: string): boolean {
    return this.#allowedOrigins.some((allowedOrigin) => {
      if (allowedOrigin instanceof RegExp) {
        // RegExp.test() mutates lastIndex for global and sticky expressions,
        // so test a copy to keep repeated handshake messages deterministic.
        return new RegExp(allowedOrigin).test(origin);
      }

      return allowedOrigin === origin || allowedOrigin === '*';
    });
  }

  #getTargetOrigin(): string {
    if (!this.#concreteRemoteOrigin) {
      throw new PenpalError(
        'TRANSMISSION_FAILED',
        'Cannot send message because the remote origin is not established',
      );
    }

    // An opaque origin, such as a file: or data: URL, requires a wildcard
    // to post messages. Use it only if the app explicitly allowed it.
    return this.#concreteRemoteOrigin === 'null' &&
      this.#allowedOrigins.includes('*')
      ? '*'
      : this.#concreteRemoteOrigin;
  }

  #handleMessageFromWindow = ({
    source,
    origin,
    ports,
    data,
  }: MessageEvent<unknown>): void => {
    const options = this.#options;
    if (
      source !== this.#remoteWindow ||
      !options?.isMessageForConnection(data)
    ) {
      return;
    }

    if (!this.#isAllowedOrigin(origin)) {
      options.log?.(
        `Received a message from origin \`${origin}\` which did not match ` +
          `allowed origins \`[${this.#allowedOrigins.join(', ')}]\``,
      );
      return;
    }

    if (data.type === 'SYN') {
      // A window can start a new handshake after navigation. Close the old
      // port before onMessage can trigger a call to the previous page.
      this.#rpcPort.close();
      this.#concreteRemoteOrigin = origin;
    }

    if (data.type === 'ACK2') {
      const port = ports[0];
      if (!port) {
        options.log?.('Ignoring ACK2 because it did not include a MessagePort');
        return;
      }
      this.#rpcPort.attach(port);
    }

    options.onMessage(data);
  };
}

export default WindowMessenger;
