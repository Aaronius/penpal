import { expectTypeOf } from 'vitest';
import {
  connect,
  CallOptions,
  Reply,
  WindowMessenger,
  type Connection,
  type InitializeMessengerOptions,
  type Message,
  type MessageHandler,
  type RemoteProxy,
} from '../../src/index.js';

type ChildMethods = {
  multiply(a: number, b: number): number;
  multiplyWithPromisedValue(a: number, b: number): Promise<number>;
  multiplyWithReplyInstance(a: number, b: number): Reply<number>;
  multiplyWithPromisedReplyInstance(
    a: number,
    b: number,
  ): Promise<Reply<number>>;
  multiplyWithReplyInstanceAndPromisedReturnValue(
    a: number,
    b: number,
  ): Reply<Promise<number>>;
  multiplyWithPromisedReplyInstanceAndPromisedReturnValue(
    a: number,
    b: number,
  ): Promise<Reply<Promise<number>>>;
  multiplyWithReplyLikeObject(a: number, b: number): { value: number };
  multiplyWithTransferables(
    aDataView: DataView,
    bDataView: DataView,
  ): Reply<DataView>;
};

declare const messenger: WindowMessenger;
declare const remoteWindow: Window;
declare const onMessage: (data: unknown) => void;
declare const isMessageForConnection: (data: unknown) => data is Message;
declare const windowLike: {
  postMessage: (
    message: unknown,
    options?: {
      targetOrigin?: string;
      transfer?: Transferable[];
    },
  ) => void;
};

expectTypeOf<CallOptions>().toExtend<{
  readonly transferables: Transferable[] | undefined;
  readonly timeout: number | undefined;
}>();
expectTypeOf<Reply>().toExtend<{
  readonly transferables: Transferable[] | undefined;
}>();
expectTypeOf<MessageHandler>().toEqualTypeOf<(data: unknown) => void>();
expectTypeOf<keyof InitializeMessengerOptions>().toEqualTypeOf<
  'isMessageForConnection' | 'log' | 'onMessage' | 'onDisconnect'
>();
expectTypeOf<
  InitializeMessengerOptions['isMessageForConnection']
>().toEqualTypeOf<typeof isMessageForConnection>();

const initializeOptionsWithoutLog: InitializeMessengerOptions = {
  isMessageForConnection,
  onMessage,
};
const initializeOptionsWithUndefinedLog: InitializeMessengerOptions = {
  isMessageForConnection,
  log: undefined,
  onMessage,
};
void initializeOptionsWithoutLog;
void initializeOptionsWithUndefinedLog;

void new CallOptions({
  transferables: undefined,
  timeout: undefined,
});
void new Reply('value', { transferables: undefined });
void new WindowMessenger({
  remoteWindow,
  allowedOrigins: undefined,
});
void new WindowMessenger({ remoteWindow: windowLike });
void connect<ChildMethods>({
  messenger,
  methods: undefined,
  timeout: undefined,
  channel: undefined,
  log: undefined,
});

const connection = connect<ChildMethods>({ messenger });
expectTypeOf(connection).toEqualTypeOf<Connection<ChildMethods>>();
expectTypeOf(connection.promise).toEqualTypeOf<
  Promise<RemoteProxy<ChildMethods>>
>();

declare const child: RemoteProxy<ChildMethods>;

expectTypeOf(child.multiply(2, 3)).toEqualTypeOf<Promise<number>>();
expectTypeOf(child.multiplyWithPromisedValue(2, 3)).toEqualTypeOf<
  Promise<number>
>();
expectTypeOf(child.multiply(2, 3, new CallOptions())).toEqualTypeOf<
  Promise<number>
>();
expectTypeOf(child.multiply(2, 3, new CallOptions({}))).toEqualTypeOf<
  Promise<number>
>();
expectTypeOf(
  child.multiply(2, 3, new CallOptions({ transferables: [] })),
).toEqualTypeOf<Promise<number>>();
// @ts-expect-error Message options must be an instance of CallOptions.
void child.multiply(2, 3, { transferables: [] });
expectTypeOf(child.multiplyWithReplyInstance(2, 3)).toEqualTypeOf<
  Promise<number>
>();
expectTypeOf(child.multiplyWithPromisedReplyInstance(2, 3)).toEqualTypeOf<
  Promise<number>
>();
expectTypeOf(
  child.multiplyWithReplyInstanceAndPromisedReturnValue(2, 3),
).toEqualTypeOf<Promise<number>>();
expectTypeOf(
  child.multiplyWithPromisedReplyInstanceAndPromisedReturnValue(2, 3),
).toEqualTypeOf<Promise<number>>();
const replyLikeResult = child.multiplyWithReplyLikeObject(2, 3);
// @ts-expect-error A reply-like structure should not be interpreted as a Reply instance.
const _replyLikeShouldNotBeReply: Promise<Reply> = replyLikeResult;

declare const input1DataView: DataView;
declare const input2DataView: DataView;
expectTypeOf(
  child.multiplyWithTransferables(
    input1DataView,
    input2DataView,
    new CallOptions({
      transferables: [input1DataView.buffer, input2DataView.buffer],
    }),
  ),
).toEqualTypeOf<Promise<DataView>>();
