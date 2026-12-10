import React from 'react';
import { AbsoluteFill, Html5Audio, interpolate, Sequence, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { character, FONT, useJson } from './data';
import { RaceBall } from './RaceBall';
import type { RaceCard, RaceMeta } from './types';

const BG = 'linear-gradient(160deg, #0b1230, #241348 60%, #0b1230)';
const GREEN = 'rgba(52, 199, 123, 0.16)';
const RED = 'rgba(220, 76, 100, 0.10)';

/**
 * Tournament card (gold table). The data comes from `card.json` in the replay folder, so one composition can show
 * any table without new code. Rows fade in one by one; the columns are sized to fit the longest list.
 */
export const CardView: React.FC<{ meta: RaceMeta }> = ({ meta }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const card = useJson<RaceCard>('card.json');
  if (!card) return <AbsoluteFill style={{ background: BG }} />;
  const cols = card.columns.length || 1;
  const colW = cols === 1 ? 1180 : 830;
  const gap = cols === 1 ? 0 : 60;
  const totalW = cols * colW + (cols - 1) * gap;
  const left = (1920 - totalW) / 2;
  const maxRows = Math.max(...card.columns.map((c) => c.rows.length), 1);
  const available = 700;
  const rowH = Math.min(52, Math.max(26, Math.floor(available / maxRows)));
  const ballR = Math.min(18, rowH * 0.37);
  const titleSize = Math.min(88, Math.floor(1700 / Math.max(1, card.title.length * 0.58)));
  const subtitle = card.subtitle ?? '';
  const subtitleSize = Math.min(32, Math.floor(1600 / Math.max(1, subtitle.length * 0.52)));
  const sfx = meta.sfx?.files ?? {};
  return (
    <AbsoluteFill style={{ background: BG }}>
      <svg width={1920} height={1080} viewBox="0 0 1920 1080">
        <text x={960} y={120} textAnchor="middle" fontFamily={FONT} fontWeight={900} fontSize={titleSize} fill="#ffd23f">
          {card.title}
        </text>
        {subtitle ? (
          <text x={960} y={182} textAnchor="middle" fontFamily={FONT} fontWeight={600} fontSize={subtitleSize} fill="#fff" opacity={0.9}>
            {subtitle}
          </text>
        ) : null}
        {card.columns.map((col, ci) => {
          const x = left + ci * (colW + gap);
          const qualified = col.rows.some((r) => r.qualified);
          return (
            <g key={col.title}>
              <text x={x + colW / 2} y={258} textAnchor="middle" fontFamily={FONT} fontWeight={800} fontSize={30} fill={qualified ? '#5fe3a1' : '#ff9fb0'}>
                {col.title}
              </text>
              {col.rows.map((row, i) => {
                const y = 288 + i * rowH;
                const c = character(row.id);
                const o = interpolate(frame - i * 2, [0, 8], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
                const nameSize = Math.min(28, rowH * 0.52, (colW * 0.58) / Math.max(1, c.name.length * 0.55));
                return (
                  <g key={row.id} opacity={o}>
                    <rect x={x} y={y} width={colW} height={rowH - 4} rx={rowH * 0.22} fill={qualified ? GREEN : RED} />
                    <text x={x + 30} y={y + rowH * 0.68} fontFamily={FONT} fontWeight={800} fontSize={Math.min(24, rowH * 0.46)} fill="#ffd23f">
                      {row.place ?? i + 1}
                    </text>
                    <RaceBall
                      uid={`card-${ci}-${i}`}
                      x={x + 90}
                      y={y + (rowH - 4) / 2}
                      r={ballR}
                      flag={c.flag}
                      roll={0}
                      expression={qualified ? 'happy' : 'neutral'}
                      frame={frame}
                      fps={fps}
                    />
                    <text x={x + 124} y={y + rowH * 0.68} fontFamily={FONT} fontWeight={700} fontSize={nameSize} fill="#fff">
                      {c.name}
                    </text>
                    {row.group ? (
                      <text x={x + colW - 130} y={y + rowH * 0.68} textAnchor="middle" fontFamily={FONT} fontWeight={700} fontSize={Math.min(22, rowH * 0.42)} fill="#9fb0d0">
                        {row.group}
                      </text>
                    ) : null}
                    <text x={x + colW - 30} y={y + rowH * 0.68} textAnchor="end" fontFamily={FONT} fontWeight={800} fontSize={Math.min(26, rowH * 0.48)} fill="#ffd23f">
                      {row.points ?? 0} pts
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}
        {card.footer ? (
          <text x={960} y={1040} textAnchor="middle" fontFamily={FONT} fontWeight={700} fontSize={28} fill="#fff" opacity={0.9}>
            {card.footer}
          </text>
        ) : null}
      </svg>
      {sfx.sparkle ? (
        <Sequence from={0} layout="none" name="sfx card">
          <Html5Audio src={staticFile(sfx.sparkle)} volume={0.35} />
        </Sequence>
      ) : null}
    </AbsoluteFill>
  );
};
