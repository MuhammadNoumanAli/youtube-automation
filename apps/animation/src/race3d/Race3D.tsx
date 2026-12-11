import React, { useEffect, useRef, useState } from 'react';
import { AbsoluteFill, cancelRender, continueRender, delayRender, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { renderToStaticMarkup } from 'react-dom/server';
import { RaceFlag, type RaceFlagSpec } from '../race/RaceFlag';
import { RACE_COUNTRIES } from '../race/countries';
import { createRig, disposeRig, renderFrame, type Race3DData, type Rig } from './scene';
import { planShots, type Shot, type ShotPlan } from './shots';

/**
 * Race3D — one short 3D marble race, replayed from race3d/simulate3d.mjs output.
 *
 * race3d.json (the public dir) holds the track mesh, the per-frame marble transforms and the camera path, so this
 * component only draws; it never simulates. Flag textures come from the project's own RaceFlag SVG artwork,
 * rasterised once at start-up and wrapped around each sphere.
 */

const DATA_FILE = 'race3d.json';

/**
 * Rasterise a flag spec to a 256x256 canvas through the same SVG the 2D races use.
 * The flag is tiled 2x2 so the sphere shows a flag face from every side instead of a single white pole band.
 */
async function flagCanvas(flag: RaceFlagSpec, accent: string, uid: string): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.fillStyle = '#0a1424';
  ctx.fillRect(0, 0, 256, 256);
  try {
    const markup = renderToStaticMarkup(
      React.createElement(
        'svg',
        { xmlns: 'http://www.w3.org/2000/svg', viewBox: '-1 -1 2 2', width: 128, height: 128 },
        React.createElement(RaceFlag, { r: 1, flag, uid }),
      ),
    );
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
    await img.decode();
    for (const ox of [0, 128]) for (const oy of [0, 128]) ctx.drawImage(img, ox, oy, 128, 128);
  } catch {
    // keep the accent tint if the browser refuses the SVG
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, 256, 256);
  }
  return canvas;
}

type Loaded = { data: Race3DData; flags: Map<string, HTMLCanvasElement>; plan: ShotPlan };

/** Running order at a frame, straight from the recorded arc length. */
function standings(data: Race3DData, frame: number) {
  const idx = Math.max(0, Math.min(frame, data.frames - 1));
  const last = (m: Race3DData['marbles'][number]) => Math.max(0, (m.progress?.length ?? 1) - 1);
  const s = (m: Race3DData['marbles'][number]) => m.progress?.[Math.min(idx, last(m))] ?? 0;
  return data.marbles
    .map((m) => ({ m, s: s(m), done: m.finishFrame !== null && idx >= m.finishFrame }))
    .sort((a, b) => b.s - a.s || (a.m.finishFrame ?? 1e9) - (b.m.finishFrame ?? 1e9));
}

const Leaderboard: React.FC<{ data: Race3DData; sim: number; opacity: number }> = ({ data, sim, opacity }) => {
  if (opacity <= 0.001) return null;
  const rows = standings(data, sim).slice(0, 6);
  const leader = rows[0]?.s ?? 0;
  return (
    <div
      style={{
        position: 'absolute',
        top: 44,
        right: 40,
        width: 316,
        opacity,
        padding: '14px 16px 12px',
        borderRadius: 12,
        background: 'linear-gradient(180deg, rgba(6,17,32,0.86), rgba(4,11,22,0.78))',
        border: '1px solid rgba(120,215,255,0.28)',
        boxShadow: '0 10px 34px rgba(0,0,0,0.5)',
        fontFamily: 'system-ui, "Segoe UI", sans-serif',
        color: '#eaf6ff',
      }}
    >
      <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: 4.4, color: '#8fe9ff', marginBottom: 10 }}>
        LIVE ORDER
      </div>
      {rows.map((row, i) => {
        const country = RACE_COUNTRIES[row.m.id];
        const gap = leader - row.s;
        return (
          <div
            key={row.m.id}
            style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 0', position: 'relative' }}
          >
            <div style={{ width: 20, fontSize: 15, fontWeight: 800, color: i === 0 ? '#ffd166' : 'rgba(214,236,255,0.62)' }}>
              {i + 1}
            </div>
            <div style={{ width: 30, height: 21, borderRadius: 3, overflow: 'hidden', flexShrink: 0 }}>
              <svg viewBox="-1 -1 2 2" style={{ width: '100%', height: '100%', display: 'block' }}>
                {country ? <RaceFlag r={1} flag={country.flag} uid={`lb-${row.m.id}`} /> : null}
              </svg>
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontSize: 15,
                  fontWeight: 700,
                  letterSpacing: 0.6,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {(country?.name ?? row.m.id).toUpperCase()}
              </div>
              <div
                style={{
                  marginTop: 3,
                  height: 3,
                  borderRadius: 2,
                  background: 'rgba(120,215,255,0.16)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    height: '100%',
                    width: `${Math.min(100, (row.s / data.track.finishS) * 100).toFixed(1)}%`,
                    background: 'linear-gradient(90deg, #6ff3ff, #2b7fff)',
                  }}
                />
              </div>
            </div>
            <div style={{ fontSize: 13, fontWeight: 600, color: row.done ? '#7dffa8' : 'rgba(190,225,255,0.62)', width: 52, textAlign: 'right' }}>
              {row.done ? 'DONE' : i === 0 ? 'LEAD' : `+${gap.toFixed(1)}`}
            </div>
          </div>
        );
      })}
    </div>
  );
};

const Scene: React.FC<{ loaded: Loaded }> = ({ loaded }) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rigRef = useRef<Rig | null>(null);
  const [handle] = useState(() => delayRender('race3d: first frame'));

  useEffect(() => {
    if (!canvasRef.current || rigRef.current) return;
    try {
      rigRef.current = createRig(canvasRef.current, loaded.data, width, height, loaded.flags);
    } catch (err) {
      cancelRender(err instanceof Error ? err : new Error(String(err)));
    }
    return () => {
      if (rigRef.current) disposeRig(rigRef.current);
      rigRef.current = null;
    };
  }, [loaded, width, height]);

  useEffect(() => {
    if (!rigRef.current) return;
    renderFrame(rigRef.current, frame);
    continueRender(handle);
  }, [frame, handle]);

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      style={{ width: '100%', height: '100%', display: 'block' }}
    />
  );
};

const rampIn = (frame: number, at: number, over = 10) =>
  interpolate(frame, [at, at + over], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });

const rampWindow = (frame: number, from: number, to: number, edge = 12) =>
  interpolate(frame, [from, from + edge, Math.max(from + edge, to - edge), to], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

const shotOf = (plan: ShotPlan, kind: Shot['kind']): Shot => plan.shots.find((s) => s.kind === kind) ?? plan.shots[0];

const Overlay: React.FC<{ data: Race3DData; plan: ShotPlan }> = ({ data, plan }) => {
  const frame = useCurrentFrame();
  const winner = RACE_COUNTRIES[data.winner];
  const winnerMarble = data.marbles.find((m) => m.id === data.winner);
  const finishFrame = winnerMarble?.finishFrame ?? data.frames - 20;
  const seconds = finishFrame / data.fps;

  const establish = shotOf(plan, 'establish');
  const gate = shotOf(plan, 'gate');
  const finish = shotOf(plan, 'finish');
  const replay = shotOf(plan, 'replay');

  // every graphic is tied to a shot, not to a wall clock: the title belongs to the flyover, the board opens once
  // the gate has dropped and closes before the finish-line cut, and the champion card lands on the hero orbit
  const sim = plan.simOf[Math.min(frame, plan.frames - 1)];
  const titleOpacity = rampWindow(frame, 0, establish.to - 6, 14);
  const boardOpacity = rampWindow(frame, gate.to + 8, finish.from - 2, 14);
  const replayOpacity = rampWindow(frame, replay.from, replay.to, 7);
  const cardAt = plan.cardAt + 4;
  const bannerOpacity = rampIn(frame, cardAt, 10);
  const bannerRise = interpolate(frame, [cardAt, cardAt + 12], [24, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      <AbsoluteFill
        style={{
          background: 'radial-gradient(ellipse at 50% 42%, rgba(0,0,0,0) 38%, rgba(0,0,0,0.42) 100%)',
        }}
      />

      <Leaderboard data={data} sim={sim} opacity={boardOpacity} />

      {replayOpacity > 0.001 ? (
        <div
          style={{
            position: 'absolute',
            top: 46,
            left: 64,
            opacity: replayOpacity,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '7px 14px',
            borderRadius: 6,
            background: 'rgba(6,17,32,0.72)',
            border: '1px solid rgba(255,209,102,0.45)',
            fontFamily: 'system-ui, "Segoe UI", sans-serif',
            fontSize: 15,
            fontWeight: 800,
            letterSpacing: 4,
            color: '#ffd166',
          }}
        >
          <span style={{ width: 8, height: 8, borderRadius: 4, background: '#ffd166', boxShadow: '0 0 12px #ffd166' }} />
          SLOW MOTION
        </div>
      ) : null}

      <div
        style={{
          position: 'absolute',
          top: 52,
          left: 64,
          opacity: titleOpacity,
          fontFamily: 'system-ui, "Segoe UI", sans-serif',
          color: '#eaf6ff',
        }}
      >
        <div style={{ fontSize: 56, fontWeight: 800, letterSpacing: 2, lineHeight: 1 }}>MARBLE RACE 3D</div>
        <div style={{ marginTop: 12, fontSize: 24, fontWeight: 500, letterSpacing: 0.4, opacity: 0.78 }}>
          {data.subtitle}
        </div>
        <div
          style={{
            marginTop: 16,
            width: 120,
            height: 4,
            borderRadius: 2,
            background: 'linear-gradient(90deg, #6ff3ff, #2b7fff)',
            boxShadow: '0 0 18px rgba(111,243,255,0.8)',
          }}
        />
      </div>

      <div
        style={{
          position: 'absolute',
          left: 64,
          bottom: 84,
          opacity: bannerOpacity,
          transform: `translateY(${bannerRise}px)`,
          fontFamily: 'system-ui, "Segoe UI", sans-serif',
        }}
      >
        <div style={{ fontSize: 18, fontWeight: 700, letterSpacing: 5, color: '#8fe9ff', marginBottom: 8 }}>CHAMPION</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <div style={{ width: 56, height: 40, borderRadius: 5, overflow: 'hidden', boxShadow: '0 4px 16px rgba(0,0,0,0.5)' }}>
            <svg viewBox="-1 -1 2 2" style={{ width: '100%', height: '100%', display: 'block' }}>
              {winner ? <RaceFlag r={1} flag={winner.flag} uid="winner-flag" /> : null}
            </svg>
          </div>
          <div
            style={{
              fontSize: 58,
              fontWeight: 800,
              letterSpacing: 1.5,
              color: '#ffffff',
              textShadow: '0 4px 26px rgba(80,200,255,0.55)',
              lineHeight: 1,
            }}
          >
            {(winner?.name ?? data.winner).toUpperCase()}
          </div>
          <div style={{ fontSize: 30, fontWeight: 600, color: '#8fe9ff', paddingTop: 10 }}>{seconds.toFixed(2)} s</div>
        </div>
      </div>

      <div
        style={{
          position: 'absolute',
          right: 40,
          bottom: 28,
          fontFamily: 'system-ui, "Segoe UI", sans-serif',
          fontSize: 15,
          letterSpacing: 2.6,
          color: 'rgba(190,225,255,0.55)',
          fontWeight: 600,
        }}
      >
        MARBLE RACE 3D · TRACK TEST 01
      </div>
    </AbsoluteFill>
  );
};

export const Race3D: React.FC = () => {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [handle] = useState(() => delayRender('race3d: loading race data'));

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch(staticFile(DATA_FILE));
      if (!res.ok) throw new Error(`could not load ${DATA_FILE} (${res.status})`);
      const data: Race3DData = await res.json();
      const entries = await Promise.all(
        data.countries.map(async (id) => {
          const country = RACE_COUNTRIES[id];
          if (!country) throw new Error(`unknown country id "${id}" in ${DATA_FILE}`);
          return [id, await flagCanvas(country.flag, country.accent, `tex-${id}`)] as [string, HTMLCanvasElement];
        }),
      );
      if (cancelled) return;
      setLoaded({ data, flags: new Map(entries), plan: planShots(data) });
      continueRender(handle);
    })().catch((err) => cancelRender(err instanceof Error ? err : new Error(String(err))));
    return () => {
      cancelled = true;
    };
  }, [handle]);

  if (!loaded) {
    return <AbsoluteFill style={{ background: '#04060c' }} />;
  }

  return (
    <AbsoluteFill style={{ background: '#04060c' }}>
      <Scene loaded={loaded} />
      <Overlay data={loaded.data} plan={loaded.plan} />
    </AbsoluteFill>
  );
};
