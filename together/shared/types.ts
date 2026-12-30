export type User = { id: string; name: string; email?: string; avatar: string | null; online?: boolean; hasPassword?: boolean };
export type MediaKind = "upload" | "url" | "hls" | "youtube";
export type Media = {
  id: string; ownerId: string; kind: MediaKind; title: string;
  series: string | null; season: number | null; episode: number | null; genre: string | null;
  duration: number | null; poster: string | null;
  status: "uploading" | "processing" | "ready" | "failed"; progress: number; error: string | null;
  /** Playable addresses, best first. Uploads get an adaptive HLS stream plus the original file. */
  sources: { type: "hls" | "file" | "youtube"; url: string }[];
  favourite: boolean; createdAt: number;
};
/** Server-authoritative playback. `position` is the position at server time `at`. */
export type Playback = {
  mediaId: string | null; playing: boolean; position: number; rate: number;
  at: number; seq: number; by: string | null; waitingFor: string[];
};
export type PlaybackEvent = {
  t: "pb"; roomId: string; userId: string;
  type: "play" | "pause" | "seek" | "rate" | "load";
  position: number; playing: boolean; rate?: number; mediaId?: string | null;
  eventTs: number; seq: number;
};
export type Member = {
  id: string; name: string; avatar: string | null; host: boolean;
  connected: boolean; tab: string | null; mic: boolean; cam: boolean;
};
export type Perms = { partnerControl: boolean; partnerShare: boolean };
export type Message = {
  id: string; userId: string; kind: "text" | "image" | "gif"; body: string; at: number;
  reactions: Record<string, string[]>; cid?: string;
};
export type RoomSnapshot = {
  id: string; name: string; hostId: string; theme: string; background: string | null;
  perms: Perms; members: Member[]; playback: Playback; media: Media | null;
  sharing: string | null; messages: Message[]; reads: Record<string, string>; countdownAt: number | null;
};
export type PeerStatus = { userId: string; position: number; buffering: boolean; rtt: number };
