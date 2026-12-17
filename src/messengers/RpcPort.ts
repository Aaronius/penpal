import PenpalError from '../PenpalError.js';
import type {
  Message,
  MessageEventLike,
  MessagePortLike,
  PenpalTransferable,
} from '../types.js';
import type { MessageHandler } from './Messenger.js';

/** Owns the port that carries calls and replies after the browser handshake. */
class RpcPort {
  #port: MessagePortLike | undefined;
  readonly #handleMessage: (event: MessageEventLike) => void;

  constructor(onMessage: MessageHandler) {
    this.#handleMessage = ({ data }) => onMessage(data);
  }

  attach(port: MessagePortLike): void {
    this.close();
    this.#port = port;
    port.addEventListener('message', this.#handleMessage);
    port.start();
  }

  createAndTransfer(transfer: (remotePort: MessagePort) => void): void {
    const { port1, port2 } = new MessageChannel();
    this.attach(port1);
    try {
      transfer(port2);
    } catch (error) {
      // If postMessage() throws, port2 wasn't transferred to the remote,
      // so we need to close both ports.
      this.close();
      port2.close();
      throw error;
    }
  }

  sendMessage(message: Message, transferables?: PenpalTransferable[]): void {
    if (!this.#port) {
      throw new PenpalError(
        'TRANSMISSION_FAILED',
        'Cannot send message because the MessagePort is not connected',
      );
    }
    this.#port.postMessage(message, transferables);
  }

  close(): void {
    this.#port?.removeEventListener('message', this.#handleMessage);
    this.#port?.close();
    this.#port = undefined;
  }
}

export default RpcPort;
