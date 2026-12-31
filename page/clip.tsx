import { useEffectEvent } from "react";
import { required } from "../src/required.ts";
import { Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

interface Player {
  loadVideoById(o: { videoId: string; startSeconds: number }): void;
  cueVideoById(o: { videoId: string; startSeconds: number }): void;
  seekTo(s: number, ahead: boolean): void;
  playVideo(): void;
  pauseVideo(): void;
  getCurrentTime(): number;
  getPlayerState(): number;
  destroy(): void;
}
declare global {
  interface Window {
    YT?: { Player: new (at: HTMLElement, o: object) => Player };
    onYouTubeIframeAPIReady?: () => void;
  }
}
let ready: Promise<void> | undefined;
const api = () =>
  (ready ??= new Promise((done, fail) => {
    window.onYouTubeIframeAPIReady = done;
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.onerror = () => {
      ready = undefined;
      fail(new Error("no connection to YouTube"));
    };
    document.head.append(s);
  }));

/**
 * One player for all tasks. iOS lets a player start by itself only after the person has started it once, so it is
 * never replaced. Its own controls stay visible, because the first tap may have to be on the video.
 */
export function Clip(props: { youtube: string; clip: [number, number]; onPlayed: () => void }) {
  const { youtube } = props,
    [from, to] = props.clip;
  const box = useRef<HTMLDivElement>(null),
    player = useRef<Player>(null),
    shown = useRef(""),
    begun = useRef(false),
    want = useRef<number>(null), // where to jump once this video plays
    used = useRef(false),
    played = useRef(props.onPlayed);
  played.current = props.onPlayed;
  const [ok, setOk] = useState(false),
    [error, setError] = useState(""),
    [attempt, setAttempt] = useState(0),
    [slow, setSlow] = useState(false);

  useEffect(() => {
    let gone = false;
    setError("");
    const at = document.createElement("div");
    const parent = required(box.current);
    parent.append(at);
    api().then(
      () => {
        if (gone) return;
        const made: Player = new (required(window.YT).Player)(at, {
          host: "https://www.youtube-nocookie.com",
          width: "100%",
          height: "100%",
          playerVars: { playsinline: 1, rel: 0 },
          events: {
            onReady: () => {
              if (gone) return;
              player.current = made;
              setOk(true);
            },
            onError: (e: { data: number }) => setError(`YouTube error ${e.data}`),
          },
        });
      },
      (e: Error) => setError(e.message),
    );
    return () => {
      gone = true;
      player.current?.destroy();
      player.current = null;
      parent.replaceChildren();
    };
  }, [attempt]);

  function play() {
    const p = player.current;
    if (!p) return setAttempt(attempt + 1); // YouTube did not load the first time
    if (error) shown.current = "";
    setError("");
    begun.current = false;
    if (shown.current === youtube) {
      p.seekTo(from, true);
      p.playVideo();
    } else {
      want.current = from;
      p.loadVideoById({ videoId: youtube, startSeconds: from });
      shown.current = youtube;
    }
  }
  const replay = useEffectEvent(play);
  useEffect(() => {
    if (!ok) return;
    setError("");
    begun.current = false;
    if (used.current) replay();
    else {
      want.current = from;
      required(player.current).cueVideoById({ videoId: youtube, startSeconds: from });
      shown.current = youtube;
    }
    let last = from,
      then = Date.now();
    const timer = setInterval(() => {
      const p = required(player.current),
        playing = p.getPlayerState(),
        now = p.getCurrentTime();
      const end = () => {
        begun.current = false;
        played.current();
      };
      if (playing === 0 && begun.current && last >= to - 1) return end(); // the video itself ends with the clip
      if (playing !== 1) {
        then = Date.now();
        return;
      }
      setSlow(false);
      if (want.current !== null) {
        const start = want.current;
        want.current = null;
        if (Math.abs(now - start) > 0.4) return p.seekTo(start, true);
      }
      used.current = true;
      if (now >= from - 0.5 && now < Math.min(from + 1.5, to)) begun.current = true;
      // A jump ahead means the rest was not heard. Playback goes at double speed at most.
      else if (now - last > (2 * (Date.now() - then)) / 1000 + 1) begun.current = false;
      last = now;
      then = Date.now();
      if (begun.current && now >= to) {
        p.pauseVideo();
        end();
      }
    }, 50);
    return () => clearInterval(timer);
  }, [ok, youtube, from, to]);

  return (
    <div className="space-y-2">
      <div ref={box} className="aspect-video w-full overflow-hidden rounded-lg bg-black [&_iframe]:size-full" />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          The clip cannot play: {error}.
        </p>
      )}
      <Button
        variant="secondary"
        className="h-11 w-full text-base"
        disabled={!ok && !error}
        onClick={() => {
          play();
          setTimeout(() => setSlow(player.current?.getPlayerState() !== 1), 3000);
        }}
      >
        <Play /> {error ? "Try again" : "Play the marked words"}
      </Button>
      {slow && !error && (
        <p className="text-center text-sm">If nothing plays, tap the video once. After that it starts by itself.</p>
      )}
    </div>
  );
}
