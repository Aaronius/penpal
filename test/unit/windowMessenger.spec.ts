import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WindowMessenger from '../../src/messengers/WindowMessenger.js';
import connect from '../../src/connect.js';
import namespace from '../../src/namespace.js';
import { isMessage } from '../../src/guards.js';
import PenpalError from '../../src/PenpalError.js';
import type Messenger from '../../src/messengers/Messenger.js';
import type { Message } from '../../src/types.js';

type MessageListener = (event: MessageEvent) => void;

class FakeHostWindow {
  origin = 'http://parent.test';
  readonly #listeners = new Set<MessageListener>();

  addEventListener = vi.fn(
    (_eventType: string, listener: EventListenerOrEventListenerObject) => {
      this.#listeners.add(listener as MessageListener);
    },
  );

  removeEventListener = vi.fn(
    (_eventType: string, listener: EventListenerOrEventListenerObject) => {
      this.#listeners.delete(listener as MessageListener);
    },
  );

  dispatch(event: Partial<MessageEvent>) {
    for (const listener of this.#listeners) {
      listener(event as MessageEvent);
    }
  }
}

describe('WindowMessenger', () => {
  let originalWindow: unknown;
  let fakeWindow: FakeHostWindow;

  beforeEach(() => {
    originalWindow = (globalThis as { window?: unknown }).window;
    fakeWindow = new FakeHostWindow();
    (globalThis as { window: unknown }).window = fakeWindow;
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
      return;
    }

    (globalThis as { window: unknown }).window = originalWindow;
  });

  it('filters out messages from disallowed origins', () => {
    const remoteWindow = {
      postMessage: vi.fn(),
    } as unknown as Window;

    const messenger = new WindowMessenger({
      remoteWindow,
      allowedOrigins: ['http://allowed.test'],
    });

    const callback = vi.fn();

    messenger.initialize({
      isMessageForConnection: isMessage,
      onMessage: callback,
    });

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://blocked.test',
      data: {
        namespace,
        channel: undefined,
        type: 'SYN',
        participantId: 'abc',
      },
      ports: [],
    });

    expect(callback).not.toHaveBeenCalled();

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://allowed.test',
      data: {
        namespace,
        channel: undefined,
        type: 'SYN',
        participantId: 'abc',
      },
      ports: [],
    });

    expect(callback).toHaveBeenCalledTimes(1);

    messenger.destroy();
  });

  it.each([
    {
      allowedOrigin: /^http:\/\/allowed\.test$/g,
      flagName: 'global',
    },
    {
      allowedOrigin: /^http:\/\/allowed\.test$/y,
      flagName: 'sticky',
    },
  ])(
    'accepts repeated messages when the allowed origin regex uses the $flagName flag',
    ({ allowedOrigin }) => {
      const remoteWindow = {
        postMessage: vi.fn(),
      } as unknown as Window;
      const messenger = new WindowMessenger({
        remoteWindow,
        allowedOrigins: [allowedOrigin],
      });
      const callback = vi.fn();
      const message = {
        namespace,
        channel: undefined,
        type: 'SYN',
        participantId: 'abc',
      } as const;

      messenger.initialize({
        isMessageForConnection: isMessage,
        onMessage: callback,
      });

      fakeWindow.dispatch({
        source: remoteWindow,
        origin: 'http://allowed.test',
        data: message,
        ports: [],
      });
      fakeWindow.dispatch({
        source: remoteWindow,
        origin: 'http://allowed.test',
        data: message,
        ports: [],
      });

      expect(callback).toHaveBeenCalledTimes(2);

      messenger.destroy();
    },
  );

  it('targets the origin of the last accepted SYN for this connection', () => {
    const remoteWindow = { postMessage: vi.fn() } as unknown as Window;
    const messenger = new WindowMessenger({
      remoteWindow,
      allowedOrigins: ['https://first.test', 'https://second.test'],
    });
    messenger.initialize({
      isMessageForConnection: (data): data is Message =>
        isMessage(data) && data.channel === 'A',
      onMessage: vi.fn(),
    });

    const receiveSyn = (origin: string, channel: string) => {
      fakeWindow.dispatch({
        source: remoteWindow,
        origin,
        data: { namespace, channel, type: 'SYN', participantId: origin },
        ports: [],
      });
    };
    const ack = { namespace, channel: 'A', type: 'ACK1' } as const;

    receiveSyn('https://first.test', 'A');
    receiveSyn('https://second.test', 'B');
    receiveSyn('https://blocked.test', 'A');
    messenger.sendMessage(ack);
    expect(remoteWindow.postMessage).toHaveBeenLastCalledWith(ack, {
      targetOrigin: 'https://first.test',
    });

    receiveSyn('https://second.test', 'A');
    messenger.sendMessage(ack);
    expect(remoteWindow.postMessage).toHaveBeenLastCalledWith(ack, {
      targetOrigin: 'https://second.test',
    });
    messenger.destroy();
  });

  it('ignores ACK2 without a MessagePort and keeps port disconnected', () => {
    const remoteWindow = {
      postMessage: vi.fn(),
    } as unknown as Window;

    const callback = vi.fn();
    const log = vi.fn();

    const messenger = new WindowMessenger({
      remoteWindow,
      allowedOrigins: ['*'],
    });

    messenger.initialize({
      isMessageForConnection: isMessage,
      log,
      onMessage: callback,
    });

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: {
        namespace,
        channel: undefined,
        type: 'SYN',
        participantId: 'abc',
      },
      ports: [],
    });

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: {
        namespace,
        channel: undefined,
        type: 'ACK2',
      },
      ports: [],
    });

    expect(callback).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      'Ignoring ACK2 because it did not include a MessagePort',
    );

    try {
      messenger.sendMessage({
        namespace,
        channel: undefined,
        type: 'DESTROY',
      });

      throw new Error('Expected sendMessage to throw');
    } catch (error) {
      expect(error).toEqual(expect.any(PenpalError));
      expect((error as PenpalError).code).toBe('TRANSMISSION_FAILED');
    }

    messenger.destroy();
  });

  it('sends non-handshake messages over MessagePort after ACK2 includes a port', async () => {
    const remoteWindow = {
      postMessage: vi.fn(),
    } as unknown as Window;

    const messenger = new WindowMessenger({
      remoteWindow,
      allowedOrigins: ['*'],
    });

    messenger.initialize({
      isMessageForConnection: isMessage,
      onMessage: vi.fn(),
    });

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: {
        namespace,
        channel: undefined,
        type: 'SYN',
        participantId: 'abc',
      },
      ports: [],
    });

    const { port1, port2 } = new MessageChannel();

    const messagePromise = new Promise<Message>((resolve) => {
      port1.addEventListener('message', ({ data }) => {
        resolve(data as Message);
      });
      port1.start();
    });

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: {
        namespace,
        channel: undefined,
        type: 'ACK2',
      },
      ports: [port2],
    });

    messenger.sendMessage({
      namespace,
      channel: undefined,
      type: 'DESTROY',
    });

    await expect(messagePromise).resolves.toMatchObject({
      type: 'DESTROY',
      namespace,
    });

    messenger.destroy();
  });

  it('closes the old port before delivering a new participant’s SYN', async ({
    onTestFinished,
  }) => {
    const remoteWindow = {
      postMessage: vi.fn(),
    } as unknown as Window;

    const inner = new WindowMessenger({
      remoteWindow,
      allowedOrigins: ['*'],
    });

    const channel = 'test-channel';
    const syn = { namespace, channel, type: 'SYN', participantId: '0' };
    const reconnectSyn = { ...syn, participantId: '00' };
    let callDuringReconnect: Promise<unknown> | undefined;
    const messenger: Messenger = {
      initialize(options) {
        inner.initialize({
          ...options,
          onMessage(data) {
            if (data === reconnectSyn) {
              callDuringReconnect = remote
                .ping()
                .catch((error: unknown) => error);
            }
            options.onMessage(data);
          },
        });
      },
      sendMessage: inner.sendMessage,
      destroy: inner.destroy,
    };
    const connection = connect<{ ping(): void }>({ messenger, channel });
    onTestFinished(() => connection.destroy());

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: syn,
      ports: [],
    });
    // The remote can send a second SYN before it transfers the port in ACK2.
    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: syn,
      ports: [],
    });

    const { port1: firstRemotePort, port2: firstMessengerPort } =
      new MessageChannel();
    onTestFinished(() => {
      firstRemotePort.close();
      firstMessengerPort.close();
    });
    const firstCloseSpy = vi.spyOn(firstMessengerPort, 'close');
    const firstPortSendSpy = vi.spyOn(firstMessengerPort, 'postMessage');

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: {
        namespace,
        channel,
        type: 'ACK2',
      },
      ports: [firstMessengerPort],
    });
    const remote = await connection.promise;

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: { ...syn, channel: 'other-channel', participantId: '00' },
      ports: [],
    });
    expect(firstCloseSpy).not.toHaveBeenCalled();

    const { port1: secondRemotePort, port2: secondMessengerPort } =
      new MessageChannel();
    onTestFinished(() => {
      secondRemotePort.close();
      secondMessengerPort.close();
    });
    const messagePromise = new Promise<Message>((resolve) => {
      secondRemotePort.addEventListener('message', ({ data }) => {
        resolve(data as Message);
      });
      secondRemotePort.start();
    });

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: reconnectSyn,
      ports: [],
    });

    expect(firstCloseSpy).toHaveBeenCalledTimes(1);
    expect(firstPortSendSpy).not.toHaveBeenCalled();
    await expect(callDuringReconnect).resolves.toMatchObject({
      code: 'TRANSMISSION_FAILED',
    });

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: {
        namespace,
        channel,
        type: 'ACK2',
      },
      ports: [secondMessengerPort],
    });

    messenger.sendMessage({
      namespace,
      channel,
      type: 'DESTROY',
    });

    await expect(messagePromise).resolves.toMatchObject({
      type: 'DESTROY',
      namespace,
    });
  });

  it('keeps existing inbound MessagePort when ACK2 has no MessagePort', async () => {
    const remoteWindow = {
      postMessage: vi.fn(),
    } as unknown as Window;
    const log = vi.fn();

    const messenger = new WindowMessenger({
      remoteWindow,
      allowedOrigins: ['*'],
    });

    messenger.initialize({
      isMessageForConnection: isMessage,
      onMessage: vi.fn(),
      log,
    });

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: {
        namespace,
        channel: undefined,
        type: 'SYN',
        participantId: 'abc',
      },
      ports: [],
    });

    const { port1: remotePort, port2: messengerPort } = new MessageChannel();
    const closeSpy = vi.spyOn(messengerPort, 'close');
    const messagePromise = new Promise<Message>((resolve) => {
      remotePort.addEventListener('message', ({ data }) => {
        resolve(data as Message);
      });
      remotePort.start();
    });

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: {
        namespace,
        channel: undefined,
        type: 'ACK2',
      },
      ports: [messengerPort],
    });

    fakeWindow.dispatch({
      source: remoteWindow,
      origin: 'http://remote.test',
      data: {
        namespace,
        channel: undefined,
        type: 'ACK2',
      },
      ports: [],
    });

    expect(closeSpy).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      'Ignoring ACK2 because it did not include a MessagePort',
    );

    messenger.sendMessage({
      namespace,
      channel: undefined,
      type: 'DESTROY',
    });

    await expect(messagePromise).resolves.toMatchObject({
      type: 'DESTROY',
      namespace,
    });

    remotePort.close();
    messenger.destroy();
  });
});
