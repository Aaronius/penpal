import { describe, expect, it, vi } from 'vitest';
import WebWorkerMessenger from '../../src/messengers/WebWorkerMessenger.js';
import connect from '../../src/connect.js';
import PenpalError from '../../src/PenpalError.js';
import namespace from '../../src/namespace.js';
import { isMessage } from '../../src/guards.js';
import type { Message } from '../../src/types.js';

type FakeMessagePort = MessagePort & {
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
};

class FakeWorker {
  #listener: EventListenerOrEventListenerObject | undefined;
  readonly postMessage = vi.fn();

  addEventListener = (
    _eventType: string,
    listener: EventListenerOrEventListenerObject,
  ) => {
    this.#listener = listener;
  };

  removeEventListener = vi.fn();

  emit = (event: MessageEvent) => {
    if (typeof this.#listener === 'function') {
      this.#listener(event);
    } else {
      this.#listener?.handleEvent(event);
    }
  };
}

const createFakePort = (): FakeMessagePort =>
  ({
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    start: vi.fn(),
    close: vi.fn(),
  }) as unknown as FakeMessagePort;

const mockMessageChannels = (
  channels: { port1: MessagePort; port2: MessagePort }[],
) => {
  const originalMessageChannel = globalThis.MessageChannel;
  let channelIndex = 0;

  globalThis.MessageChannel = class {
    readonly port1: MessagePort;
    readonly port2: MessagePort;

    constructor() {
      const channel = channels[channelIndex++];

      if (!channel) {
        throw new Error('Unexpected MessageChannel creation');
      }

      this.port1 = channel.port1;
      this.port2 = channel.port2;
    }
  } as typeof MessageChannel;

  return () => {
    globalThis.MessageChannel = originalMessageChannel;
  };
};

describe('WebWorkerMessenger', () => {
  it('ignores a late handshake message after destroy', () => {
    const worker = new FakeWorker();
    const messenger = new WebWorkerMessenger({ worker });
    const port = createFakePort();

    messenger.initialize({
      isMessageForConnection: isMessage,
      onMessage: vi.fn(),
    });
    messenger.destroy();

    // The fake can still invoke the listener after it has been removed.
    worker.emit({
      data: { namespace, channel: undefined, type: 'ACK2' },
      ports: [port],
    } as unknown as MessageEvent);

    expect(port.start).not.toHaveBeenCalled();
  });

  it('keeps port disconnected when ACK2 has no MessagePort', () => {
    const worker = new FakeWorker();
    const messenger = new WebWorkerMessenger({
      worker,
    });

    messenger.initialize({
      isMessageForConnection: isMessage,
      onMessage: vi.fn(),
    });

    worker.emit({
      data: {
        namespace,
        channel: undefined,
        type: 'ACK2',
      },
      ports: [],
    } as unknown as MessageEvent);

    expect(() => {
      messenger.sendMessage({
        namespace,
        channel: undefined,
        type: 'DESTROY',
      });
    }).toThrowError(PenpalError);

    try {
      messenger.sendMessage({
        namespace,
        channel: undefined,
        type: 'DESTROY',
      });
    } catch (error) {
      expect((error as PenpalError).code).toBe('TRANSMISSION_FAILED');
    }

    messenger.destroy();
  });

  it('sends over MessagePort after ACK2 contains a port', async () => {
    const worker = new FakeWorker();
    const messenger = new WebWorkerMessenger({
      worker,
    });

    messenger.initialize({
      isMessageForConnection: isMessage,
      onMessage: vi.fn(),
    });

    const { port1, port2 } = new MessageChannel();

    const messageReceived = new Promise<Message>((resolve) => {
      port1.addEventListener('message', ({ data }) => {
        resolve(data as Message);
      });
      port1.start();
    });

    worker.emit({
      data: {
        namespace,
        channel: undefined,
        type: 'ACK2',
      },
      ports: [port2],
    } as unknown as MessageEvent);

    messenger.sendMessage({
      namespace,
      channel: undefined,
      type: 'DESTROY',
    });

    await expect(messageReceived).resolves.toMatchObject({
      type: 'DESTROY',
      namespace,
    });

    messenger.destroy();
  });

  it('installs a replacement port only for its own handshake', async ({
    onTestFinished,
  }) => {
    const worker = new FakeWorker();
    const messenger = new WebWorkerMessenger({
      worker,
    });

    const channel = 'test-channel';
    const connection = connect({ messenger, channel });
    onTestFinished(() => connection.destroy());
    const syn = { namespace, channel, type: 'SYN', participantId: '0' };
    worker.emit({ data: syn, ports: [] } as unknown as MessageEvent);

    const { port1: firstRemotePort, port2: firstMessengerPort } =
      new MessageChannel();
    onTestFinished(() => {
      firstRemotePort.close();
      firstMessengerPort.close();
    });
    const firstCloseSpy = vi.spyOn(firstMessengerPort, 'close');

    worker.emit({
      data: {
        namespace,
        channel,
        type: 'ACK2',
      },
      ports: [firstMessengerPort],
    } as unknown as MessageEvent);
    await connection.promise;

    const { port1: secondRemotePort, port2: secondMessengerPort } =
      new MessageChannel();
    onTestFinished(() => {
      secondRemotePort.close();
      secondMessengerPort.close();
    });
    const messageReceived = new Promise<Message>((resolve) => {
      secondRemotePort.addEventListener('message', ({ data }) => {
        resolve(data as Message);
      });
      secondRemotePort.start();
    });

    worker.emit({
      data: { namespace, channel: 'other-channel', type: 'ACK2' },
      ports: [secondMessengerPort],
    } as unknown as MessageEvent);
    expect(firstCloseSpy).not.toHaveBeenCalled();

    worker.emit({
      data: { ...syn, participantId: '00' },
      ports: [],
    } as unknown as MessageEvent);
    expect(firstCloseSpy).toHaveBeenCalledTimes(1);

    worker.emit({
      data: {
        namespace,
        channel,
        type: 'ACK2',
      },
      ports: [secondMessengerPort],
    } as unknown as MessageEvent);

    messenger.sendMessage({
      namespace,
      channel,
      type: 'DESTROY',
    });

    await expect(messageReceived).resolves.toMatchObject({
      type: 'DESTROY',
      namespace,
    });
  });

  it('keeps existing inbound MessagePort when ACK2 has no MessagePort', async () => {
    const worker = new FakeWorker();
    const log = vi.fn();
    const messenger = new WebWorkerMessenger({
      worker,
    });

    messenger.initialize({
      isMessageForConnection: isMessage,
      onMessage: vi.fn(),
      log,
    });

    const { port1: remotePort, port2: messengerPort } = new MessageChannel();
    const closeSpy = vi.spyOn(messengerPort, 'close');
    const messageReceived = new Promise<Message>((resolve) => {
      remotePort.addEventListener('message', ({ data }) => {
        resolve(data as Message);
      });
      remotePort.start();
    });

    worker.emit({
      data: {
        namespace,
        channel: undefined,
        type: 'ACK2',
      },
      ports: [messengerPort],
    } as unknown as MessageEvent);

    worker.emit({
      data: {
        namespace,
        channel: undefined,
        type: 'ACK2',
      },
      ports: [],
    } as unknown as MessageEvent);

    expect(closeSpy).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      'Ignoring ACK2 because it did not include a MessagePort',
    );

    messenger.sendMessage({
      namespace,
      channel: undefined,
      type: 'DESTROY',
    });

    await expect(messageReceived).resolves.toMatchObject({
      type: 'DESTROY',
      namespace,
    });

    remotePort.close();
    messenger.destroy();
  });

  it('closes both ports if sending ACK2 fails', ({ onTestFinished }) => {
    const port1 = createFakePort();
    const port2 = createFakePort();
    onTestFinished(mockMessageChannels([{ port1, port2 }]));
    const worker = new FakeWorker();
    const error = new Error('Transfer failed');
    worker.postMessage.mockImplementation(() => {
      throw error;
    });
    const messenger = new WebWorkerMessenger({ worker });
    messenger.initialize({
      isMessageForConnection: isMessage,
      onMessage: vi.fn(),
    });
    onTestFinished(() => messenger.destroy());

    expect(() =>
      messenger.sendMessage({ namespace, channel: undefined, type: 'ACK2' }),
    ).toThrow(error);
    expect(port1.removeEventListener).toHaveBeenCalledTimes(1);
    expect(port1.close).toHaveBeenCalledTimes(1);
    expect(port2.close).toHaveBeenCalledTimes(1);
  });

  it('closes previous outbound MessagePort when sending duplicate ACK2', () => {
    const firstPort = createFakePort();
    const secondPort = createFakePort();
    const restoreMessageChannel = mockMessageChannels([
      { port1: firstPort, port2: createFakePort() },
      { port1: secondPort, port2: createFakePort() },
    ]);
    const worker = new FakeWorker();
    const messenger = new WebWorkerMessenger({
      worker,
    });

    try {
      messenger.initialize({
        isMessageForConnection: isMessage,
        onMessage: vi.fn(),
      });

      messenger.sendMessage({
        namespace,
        channel: undefined,
        type: 'ACK2',
      });
      messenger.sendMessage({
        namespace,
        channel: undefined,
        type: 'ACK2',
      });

      expect(firstPort.removeEventListener).toHaveBeenCalledTimes(1);
      expect(firstPort.close).toHaveBeenCalledTimes(1);
      expect(secondPort.close).not.toHaveBeenCalled();
    } finally {
      messenger.destroy();
      restoreMessageChannel();
    }
  });
});
