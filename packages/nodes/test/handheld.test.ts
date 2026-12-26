import { describe, expect, test } from 'bun:test';
import { handheldCorners, type Handheld } from '../src/transform/handheld.ts';

/** The corners at one frame, computed from the very expressions ffmpeg gets. */
function at(expressions: string[], frame: number): number[] {
  return expressions.map((text) =>
    new Function('sin', 'cos', 'abs', 'frame', `return ${text.replaceAll('(in/', '(frame/')}`)(Math.sin, Math.cos, Math.abs, frame) as number,
  );
}
const move: Handheld = { style: 'handheld', amount: 100, speed: 1, rotation: 100, take: 1 };
const FPS = 25;

describe('handheld camera', () => {
  test('what is shown never leaves the picture, however strong the shake', () => {
    for (const style of ['calm', 'handheld', 'walking', 'running'] as const) {
      for (const [width, height] of [[1920, 1080], [1080, 1920], [640, 640], [1920, 200]] as const) {
        const corners = handheldCorners({ ...move, style, amount: 300, rotation: 200, speed: 3 }, width, height, FPS);
        for (let frame = 0; frame < FPS * 40; frame += 3) {
          const points = at(corners, frame);
          const outside = points.filter((value, i) => value < 0 || value > (i % 2 ? height : width));
          expect([style, width, height, frame, outside]).toEqual([style, width, height, frame, []]);
        }
      }
    }
  });

  test('the frame is never still, and shows nearly the whole picture', () => {
    const corners = handheldCorners(move, 1920, 1080, FPS);
    for (let frame = 0; frame < FPS * 20; frame += FPS) {
      const [now, later] = [at(corners, frame), at(corners, frame + FPS)];
      expect(Math.max(...now.map((value, i) => Math.abs(value - later[i]!)))).toBeGreaterThan(1);
    }
    const [x0, , x1] = at(corners, 0);
    expect((x1! - x0!) / 1920).toBeGreaterThan(0.93);
  });

  test('a take can be repeated, another one moves differently', () => {
    expect(handheldCorners(move, 640, 360, FPS)).toEqual(handheldCorners(move, 640, 360, FPS));
    expect(handheldCorners({ ...move, take: 2 }, 640, 360, FPS)).not.toEqual(handheldCorners(move, 640, 360, FPS));
  });
});
