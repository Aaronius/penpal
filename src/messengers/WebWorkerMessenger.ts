import type {
  Message,
  MessageEventLike,
  MessageEventTarget,
  PenpalTransferable,
} from '../types.js';
import PenpalError from '../PenpalError.js';
import type Messenger from './Messenger.js';
import type { InitializeMessengerOptions } from './Messenger.js';
import RpcPort from './RpcPort.js';

// The minimal worker API this messenger uses internally in every environment.
// Also used for the public `worker` option when no global Worker type is
// available, such as in Node-only projects. Avoid referencing browser-only
// Worker and DedicatedWorkerGlobalScope types so those projects can import
// Penpal without browser declarations.
type WorkerEndpoint = MessageEventTarget & {
  postMessage(
    message: unknown,
    options?: { transfer?: PenpalTransferable[] },
  ): void;
};

// When browser types are available, derive the instance type from the global
// Worker constructor. This lets the `worker` option retain the browser's full
// addEventListener/removeEventListener signatures (e.g. 'error' events and
// options such as { once: true }), rather than only our 'message' signature.
// In Node-only projects without a global Worker, use WorkerEndpoint instead
// so importing Penpal does not require browser types.
type NativeWorker = typeof globalThis extends {
  Worker: { prototype: infer Instance };
}
  ? Instance
  : WorkerEndpoint;

type WorkerLike = Pick<
  NativeWorker,
  'postMessage' | 'addEventListener' | 'removeEventListener'
>;

type WebWorkerMessengerOptions = {
  /**
   * The web worker receiving/sending communication from/to the parent window.
   * If this messenger is being used within the worker, `worker` should
   * typically be set to `self`.
   */
  worker: WorkerLike;
};

/** Exchanges handshake messages with a worker and uses a port for RPC. */
class WebWorkerMessenger implements Messenger {
  readonly #worker: WorkerEndpoint;
  #options: InitializeMessengerOptions | undefined;
  readonly #rpcPort = new RpcPort((data) => this.#options?.onMessage(data));

  constructor({ worker }: WebWorkerMessengerOptions) {
    if (!worker) {
      throw new PenpalError('INVALID_ARGUMENT', 'worker must be defined');
    }

    this.#worker = worker;
  }

  initialize = (options: InitializeMessengerOptions): void => {
    this.#options = options;
    this.#worker.addEventListener('message', this.#handleMessageFromWorker);
  };

  sendMessage = (
    message: Message,
    transferables?: PenpalTransferable[],
  ): void => {
    if (message.type === 'SYN' || message.type === 'ACK1') {
      this.#worker.postMessage(message, {
        ...(transferables === undefined ? {} : { transfer: transferables }),
      });
      return;
    }

    if (message.type === 'ACK2') {
      this.#rpcPort.createAndTransfer((remotePort) => {
        this.#worker.postMessage(message, {
          transfer: [remotePort, ...(transferables ?? [])],
        });
      });
      return;
    }

    this.#rpcPort.sendMessage(message, transferables);
  };

  destroy = (): void => {
    this.#options = undefined;
    this.#worker.removeEventListener('message', this.#handleMessageFromWorker);
    this.#rpcPort.close();
  };

  #handleMessageFromWorker = ({ data, ports }: MessageEventLike): void => {
    const options = this.#options;
    if (!options?.isMessageForConnection(data)) {
      return;
    }

    if (data.type === 'SYN') {
      // A new handshake replaces the port. Close it before onMessage can
      // trigger a call over the previous connection.
      this.#rpcPort.close();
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

export default WebWorkerMessenger;
