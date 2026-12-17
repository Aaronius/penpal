import type { Message, Log, PenpalTransferable } from '../types.js';

/** Receives a payload from the transport. */
export type MessageHandler = (data: unknown) => void;

export type InitializeMessengerOptions = {
  /**
   * Checks whether the received data is a Penpal message for this
   * connection by matching its namespace and channel.
   *
   * Use this before acting on a message. Messengers that only forward
   * data can call onMessage directly.
   */
  isMessageForConnection: (data: unknown) => data is Message;
  /** Optional function for logging messages that help debug communication. */
  log?: Log | undefined;
  /**
   * Call this with each incoming payload, preserving the order in which
   * messages are received.
   */
  onMessage: MessageHandler;
  /**
   * Call when the remote has permanently stopped, such as when a Node worker
   * exits. Penpal closes the connection and rejects pending calls.
   *
   * If the messenger discovers during initialize() that the remote has
   * already stopped, it can call onDisconnect() and return. Penpal calls
   * the messenger's destroy() immediately and skips the handshake.
   */
  onDisconnect?: (() => void) | undefined;
};

/** Sends and receives Penpal messages between the two sides of a connection. */
export default interface Messenger {
  /**
   * Sends a message to the remote. Pass any transferables to the underlying
   * messaging mechanism so their ownership moves to the recipient.
   * Throw if the message cannot be sent.
   */
  sendMessage: (message: Message, transferables?: PenpalTransferable[]) => void;
  /**
   * Saves the callbacks supplied by Penpal and starts listening for messages.
   * connect() calls this before starting the handshake.
   */
  initialize: (options: InitializeMessengerOptions) => void;
  /**
   * Removes listeners, clears callbacks, and releases messaging resources
   * owned by this messenger. Penpal calls this when the connection closes.
   */
  destroy: () => void;
}
