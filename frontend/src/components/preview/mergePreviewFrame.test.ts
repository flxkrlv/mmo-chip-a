import { expect, test } from "vitest";
import { mergePointToDie, mergePreviewCamera, type MergePhotoFrame } from "./mergePreviewFrame";

const box = { w: 40, h: 20 };
const frame: MergePhotoFrame = {
  origin: { x: 5, y: 7 }, box, sourceBox: box,
  source: { x: 100, y: 200 }, ratio: 1
};

test.each([
  [0, { x: 114, y: 203 }],
  [90, { x: 127, y: 204 }],
  [180, { x: 126, y: 217 }],
  [270, { x: 113, y: 216 }]
] as const)("maps a mirrored %i° member's stretched canonical position to die pixels", (rotation, expected) => {
  const member: MergePhotoFrame = {
    ...frame,
    cell: { id: "c", cellTypeId: "t", x: 100, y: 200, rotation, flippedH: true },
    warp: { x: [{ src: 0, dst: 0 }, { src: 26, dst: 12 }, { src: 40, dst: 40 }] }
  };
  expect(mergePointToDie({ x: 17, y: 10 }, member)).toEqual(expected);
});

test("uses the owner die's coordinates for a transformed whole-type candidate", () => {
  const candidate: MergePhotoFrame = {
    ...frame,
    sourceBox: { w: 24, h: 12 },
    ratio: 2,
    cell: { id: "c", cellTypeId: "t", x: 100, y: 200, rotation: 90 },
    align: { orientation: { rotation: 270, flippedV: true }, dx: 4, dy: -2, scale: 1.5 }
  };
  expect(mergePointToDie({ x: 26, y: 18 }, candidate)).toEqual({ x: 105, y: 202 });
});

test("side-by-side cursor uses pane-local coordinates and a shared comparison camera", () => {
  const view = { center: { x: 25, y: 17 }, origin: { x: 0, y: 0 }, zoom: 2, halfWidth: 100, frames: { specimen: frame } };
  const left = mergePreviewCamera(view, { x: 30, y: 24 }, "specimen");
  const right = mergePreviewCamera(view, { x: 130, y: 24 }, "specimen");
  expect(left).toEqual({ center: { x: 120, y: 210 }, cursor: { x: 110, y: 205 }, zoom: 2 });
  expect(right).toEqual(left);
  expect(mergePreviewCamera(view, null, "candidate")).toBeNull();
});
