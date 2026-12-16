export type Words = Iterable<number>;
export type Packet = [number, number];
export type StreamPacket = [number, number, number, number];
export interface ChannelOptions { group?: number; channel?: number; time?: number }
export interface ValueOptions extends ChannelOptions { value32?: number }
export interface NoteOptions extends ChannelOptions { velocity?: number; velocity16?: number; attributeType?: number; attribute?: number }
export interface ProgramOptions extends ChannelOptions { bank?: number }
export interface ControllerOptions extends ValueOptions { relative?: boolean; delta?: number }
export interface PerNoteControllerOptions extends ValueOptions { registered?: boolean }
export interface ManagementOptions extends ChannelOptions { detach?: boolean; reset?: boolean }
export interface SysexOptions { group?: number; time?: number }
export interface PacketBuilders {
  noteOn(note: number, options?: NoteOptions): Packet;
  noteOff(note: number, options?: NoteOptions): Packet;
  polyPressure(note: number, value: number, options?: ValueOptions): Packet;
  controlChange(index: number, value: number, options?: ValueOptions): Packet;
  programChange(program: number, options?: ProgramOptions): Packet;
  channelPressure(value: number, options?: ValueOptions): Packet;
  pitchBend(value: number, options?: ValueOptions): Packet;
  perNotePitchBend(note: number, value: number, options?: ValueOptions): Packet;
  perNoteController(note: number, index: number, value: number, options?: PerNoteControllerOptions): Packet;
  registeredController(index: number, value: number, options?: ControllerOptions): Packet;
  assignableController(index: number, value: number, options?: ControllerOptions): Packet;
  perNoteManagement(note: number, options?: ManagementOptions): Packet;
  /** Payload only, without F0/F7 framing. */
  sysex(bytes: Iterable<number>, options?: SysexOptions): Packet[];
}
export const packets: Readonly<PacketBuilders>;
export interface UMPMessageEvent extends Event { readonly data: Uint32Array; readonly receivedTime: number; readonly playbackTime?: number }
export interface BridgePort extends EventTarget {
  readonly id: string;
  readonly name: string;
  readonly manufacturer: string;
  readonly version: string;
  readonly type: 'input' | 'output';
  readonly state: 'connected' | 'disconnected';
  readonly connection: 'open' | 'closed' | 'pending';
  onumpmessage?: ((event: UMPMessageEvent) => void) | null;
  open(): Promise<BridgePort>;
  close(): Promise<BridgePort>;
  sendUMP(words: Iterable<number>, timestamp?: number): Promise<void>;
  clear(): void;
}
export interface BridgeAccess extends EventTarget {
  readonly inputs: Map<string, BridgePort>;
  readonly outputs: Map<string, BridgePort>;
  readonly capabilities: Readonly<Record<string, unknown>>;
  readonly sysexEnabled: boolean;
  readonly timing?: { receivedMessages: number; lateMessages: number; maxLatenessMs: number; receiveBufferMs: number; roundTripMs: number; clockOffsetMs: number };
  close(): Promise<void>;
}
export interface MIDI2Navigator { requestMIDI2Access(options?: { sysex?: boolean; receiveBufferMs?: number }): Promise<BridgeAccess> }
export interface ParseContext { input?: BridgePort; receivedTime?: number; playbackTime?: number }
export interface ParsedBase extends ParseContext {
  type: string;
  words: number[];
  messageType: number;
  group: number | undefined;
  protocol: 1 | 2 | undefined;
  channel?: number;
}
export interface NoteMessage extends ParsedBase {
  type: 'noteon' | 'noteoff'; channel: number; protocol: 1 | 2; group: number;
  note: number; velocity: number; velocity16: number; velocityNormalized: number;
  attributeType: number; attribute: number;
}
export interface ValueMessage extends ParsedBase {
  type: 'polypressure' | 'controlchange' | 'channelpressure' | 'pitchbend' | 'pernotepitchbend' | 'pernotecontroller' | 'registeredcontroller' | 'assignablecontroller';
  channel: number; protocol: 1 | 2; group: number;
  value: number; value32: number; valueNormalized: number;
  note?: number; index?: number; registered?: boolean; relative?: boolean;
  bank?: number; controller?: number; delta?: number;
}
export interface ProgramMessage extends ParsedBase { type: 'programchange'; channel: number; protocol: 1 | 2; group: number; program: number; bank: number | undefined }
export interface ManagementMessage extends ParsedBase { type: 'pernotemanagement'; channel: number; protocol: 2; group: number; note: number; detach: boolean; reset: boolean }
export interface SysexMessage extends ParsedBase { type: 'sysex'; protocol: 1; group: number; data: Uint8Array; part: number | undefined }
export interface SystemMessage extends ParsedBase { type: 'system'; protocol: 1; group: number; status: number; data: Uint8Array }
export interface FlexDataMessage extends ParsedBase {
  type: 'flexdata'; protocol: 2; group: number; form: number; address: 'channel' | 'group';
  statusBank: number; status: number; flexKind?: 'tempo' | 'timesignature' | 'metronome' | 'keysignature' | 'chordname' | 'text';
  bpm?: number; tenNsPerQuarter?: number; numerator?: number; denominator?: number; num32ndNotes?: number;
  clocksPerPrimary?: number; barAccent1?: number; subdiv1?: number;
  sharpsFlats?: number; tonic?: number; chordType?: number; chord?: string; text?: string;
}
export interface UnknownMessage extends ParsedBase { type: 'unknown' }
export type ParsedMessage = NoteMessage | ValueMessage | ProgramMessage | ManagementMessage | SysexMessage | SystemMessage | FlexDataMessage | UnknownMessage;
export function validateUMP(data: Words): number[];
export function parseUMP(data: Words, context?: ParseContext): ParsedMessage;
/** MIDI min-center-max bit replication up; truncation down. */
export function scaleValue(value: number, fromBits: number, toBits: number): number;
export function toUint16(value: number): number;
export function toUint32(value: number): number;
export function normalize(value: number, bits?: number): number;
export function toPitch32(value: number): number;
export function normalizePitch(value: number, bits?: number): number;
export interface MIDI2Output {
  readonly port: BridgePort;
  readonly id: string; readonly name: string; readonly manufacturer: string; readonly version: string;
  readonly state: BridgePort['state']; readonly connection: BridgePort['connection'];
  open(): Promise<BridgePort>;
  close(): Promise<BridgePort>;
  send(words: Words, time?: number): Promise<void>;
  clear(): void;
  noteOn(note: number, options?: NoteOptions): Promise<void>;
  noteOff(note: number, options?: NoteOptions): Promise<void>;
  polyPressure(note: number, value: number, options?: ValueOptions): Promise<void>;
  controlChange(index: number, value: number, options?: ValueOptions): Promise<void>;
  programChange(program: number, options?: ProgramOptions): Promise<void>;
  channelPressure(value: number, options?: ValueOptions): Promise<void>;
  pitchBend(value: number, options?: ValueOptions): Promise<void>;
  perNotePitchBend(note: number, value: number, options?: ValueOptions): Promise<void>;
  perNoteController(note: number, index: number, value: number, options?: PerNoteControllerOptions): Promise<void>;
  registeredController(index: number, value: number, options?: ControllerOptions): Promise<void>;
  assignableController(index: number, value: number, options?: ControllerOptions): Promise<void>;
  perNoteManagement(note: number, options?: ManagementOptions): Promise<void>;
  sysex(bytes: Iterable<number>, options?: SysexOptions): Promise<void>;
}
export interface ClientEvents {
  ump: { type: 'ump'; words: number[]; data: Uint32Array; input: BridgePort; receivedTime: number; playbackTime?: number };
  message: ParsedMessage;
  noteon: NoteMessage; noteoff: NoteMessage;
  polypressure: ValueMessage; controlchange: ValueMessage; programchange: ProgramMessage;
  channelpressure: ValueMessage; pitchbend: ValueMessage; pernotepitchbend: ValueMessage;
  pernotecontroller: ValueMessage; registeredcontroller: ValueMessage; assignablecontroller: ValueMessage;
  pernotemanagement: ManagementMessage; sysex: SysexMessage; system: SystemMessage; unknown: UnknownMessage;
  devicechange: { type: 'devicechange'; port?: BridgePort };
  connect: { type: 'connect'; access: BridgeAccess };
  disconnect: { type: 'disconnect'; access: BridgeAccess; error: Error };
  error: { type: 'error'; error: Error; input?: BridgePort };
}
export interface FunctionBlock { block: number; name?: string; active: boolean; direction?: 'input' | 'output' | 'bidirectional'; midi1: 'no' | 'unrestricted' | '31250'; uiHint?: 'input' | 'output' | 'bidirectional'; firstGroup: number; groups: number; ciVersion: number; maxSysex8Streams: number }
export interface DeviceIdentity { manufacturer: number[]; family: number; model: number; revision: number }
export interface EndpointDescription {
  umpVersion?: { major: number; minor: number }; protocols?: { midi1: boolean; midi2: boolean };
  jitterReduction?: { transmit: boolean; receive: boolean }; staticFunctionBlocks?: boolean;
  name?: string; productInstanceId?: string; identity: DeviceIdentity | null; functionBlocks: FunctionBlock[];
}
/** A parsed UMP Stream message (message type 0xF). `type` names it, e.g. 'endpointinfo' or 'functionblockinfo'. */
export interface StreamMessage extends ParsedBase { type: string; [key: string]: unknown }
export const streamPackets: {
  /** filter bits: 1 info, 2 identity, 4 name, 8 product instance ID, 16 stream configuration; default 31. */
  endpointDiscovery(options?: { major?: number; minor?: number; filter?: number }): StreamPacket;
  functionBlockDiscovery(block?: number, filter?: number): StreamPacket;
  streamConfigurationRequest(protocol: 1 | 2, options?: { jitterReceive?: boolean; jitterTransmit?: boolean }): Packet;
};
export class EndpointCollector {
  readonly complete: boolean;
  add(message: StreamMessage): boolean;
  result(): EndpointDescription;
}
export type Profile = [number, number, number, number, number];
export interface CIMessage { type: string; deviceId: number; subtype: number; version: number; source: number; destination: number; [key: string]: unknown }
export interface CIDevice extends CIMessage {
  type: 'discoveryreply'; identity: DeviceIdentity; maxSysexSize: number; functionBlock: number;
  categories: { profiles: boolean; propertyExchange: boolean; processInquiry: boolean; raw: number };
}
export const ci: { broadcast: number; categories: { profiles: 4; propertyExchange: 8; processInquiry: 16 }; scope: { group: 0x7e; functionBlock: 0x7f } };
/** Builds MIDI-CI SysEx payloads (without F0/F7) for MIDI2Output.sysex(). */
export const ciMessages: Record<'discoveryInquiry' | 'discoveryReply' | 'profileInquiry' | 'profileInquiryReply' | 'setProfileOn' | 'setProfileOff' | 'profileEnabled' | 'profileDisabled' | 'invalidateMUID', (options: Record<string, unknown>) => number[]>;
/** Returns null when the SysEx payload is not MIDI-CI. */
export function parseCI(data: ArrayLike<number>): CIMessage | null;
export function randomMUID(random?: () => number): number;
export interface ConversationOptions { /** Milliseconds to wait, default 1000. */ timeout?: number; group?: number }
export interface MIDI2Client {
  readonly connected: boolean; readonly closed: boolean;
  readonly timing: BridgeAccess['timing'];
  readonly inputs: BridgePort[]; readonly outputs: MIDI2Output[];
  readonly capabilities: BridgeAccess['capabilities'] | undefined; readonly sysexEnabled: boolean;
  input(idOrName: string): BridgePort | undefined;
  output(idOrName: string): MIDI2Output | undefined;
  on<K extends keyof ClientEvents>(type: K, fn: (event: ClientEvents[K]) => void): () => void;
  off<K extends keyof ClientEvents>(type: K, fn: (event: ClientEvents[K]) => void): void;
  /** Reads a device's UMP endpoint and function blocks. */
  discoverEndpoint(input: BridgePort | string, output: MIDI2Output | string, options?: ConversationOptions & { filter?: number }): Promise<EndpointDescription>;
  /** Finds MIDI-CI devices; the result also carries your `muid`. Requires `sysex: true`. */
  discoverCI(input: BridgePort | string, output: MIDI2Output | string, options?: ConversationOptions & { muid?: number; categories?: number; maxSysexSize?: number; identity?: DeviceIdentity }): Promise<CIDevice[] & { muid: number }>;
  inquireProfiles(input: BridgePort | string, output: MIDI2Output | string, options: ConversationOptions & { source: number; destination: number; deviceId?: number }): Promise<{ enabled: Profile[]; disabled: Profile[] }>;
  setProfile(input: BridgePort | string, output: MIDI2Output | string, options: ConversationOptions & { source: number; destination: number; profile: Profile; enabled?: boolean; scope?: number; channels?: number }): Promise<CIMessage>;
  close(): Promise<void>;
}
export interface ConnectOptions {
  sysex?: boolean;
  /** Optional input jitter buffer, 0–100 ms; default 0. Adds latency. */
  receiveBufferMs?: number;
  reconnect?: boolean;
  autoOpenInputs?: boolean;
  navigator?: MIDI2Navigator;
  /** Initial retry delay in milliseconds, default 250. */
  reconnectDelay?: number;
  /** Maximum retry delay in milliseconds, default 10000. */
  maxReconnectDelay?: number;
  /** Maximum reassembled SysEx7 payload per input/group, default 65536. */
  maxSysexBytes?: number;
}
export function isMIDI2Available(navigator?: MIDI2Navigator | object): boolean;
export function connectMIDI2(options?: ConnectOptions): Promise<MIDI2Client>;
