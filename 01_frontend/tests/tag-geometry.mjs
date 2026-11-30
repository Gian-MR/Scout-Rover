import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const publicDirectory = new URL("../public/", import.meta.url);
const vendor = vm.createContext({});
for (const filename of ["cv.js", "aruco.js", "apriltag_36h11.js", "svd.js", "posit1.js"]) {
  vm.runInContext(readFileSync(new URL("vendor/aruco/" + filename, publicDirectory), "utf8"), vendor);
}

let canvasSource;
globalThis.window = vendor;
globalThis.document = {
  createElement: () => ({
    getContext: () => ({
      drawImage(source) {
        canvasSource = source;
      },
      getImageData() {
        return canvasSource;
      },
    }),
  }),
};
const { detectAprilTag, getTagHeading } = await import("../../vision/apriltag/detect-tag.js");
const { estimateTagPose, estimateTagPosition, projectRoverFootprint } = await import(
  "../../vision/apriltag/tag-pose.js"
);

function roverTagCanvas() {
  const svg = readFileSync(new URL("rover-tag.svg", publicDirectory), "utf8");
  const cells = new Uint8Array(100);
  for (const [, x, y, width, height, color] of svg.matchAll(
    /<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)" fill="(white|black)"\/>/g,
  )) {
    for (let row = Number(y); row < Number(y) + Number(height); row++) {
      cells.fill(color === "white" ? 255 : 0, 10 * row + Number(x), 10 * row + Number(x) + Number(width));
    }
  }
  return (quarterTurns) => {
    const size = 220;
    const data = new Uint8ClampedArray(size * size * 4).fill(255);
    for (let y = 0; y < 200; y++) {
      for (let x = 0; x < 200; x++) {
        let column = Math.floor(x / 20);
        let row = Math.floor(y / 20);
        for (let turn = 0; turn < quarterTurns; turn++) [column, row] = [row, 9 - column];
        const offset = ((y + 10) * size + x + 10) * 4;
        data[offset] = data[offset + 1] = data[offset + 2] = cells[row * 10 + column];
      }
    }
    return { width: size, height: size, data };
  };
}

test("the actual rover tag points to its printed top in every quarter turn", () => {
  const rasterize = roverTagCanvas();
  const expectedDirections = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  for (const [quarterTurns, direction] of expectedDirections.entries()) {
    const tag = detectAprilTag(rasterize(quarterTurns));
    assert.equal(tag?.id, 0);
    const { from, to } = getTagHeading(tag);
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.hypot(dx, dy);
    assert.ok(Math.hypot(dx / length - direction[0], dy / length - direction[1]) < 1e-9);
  }
});

test("calibrated footprint follows perspective, tag rotation, and lens distortion", () => {
  const camera = {
    width: 1280, height: 720, fx: 900, fy: 920, cx: 620, cy: 355,
    distortion: [-0.12, 0.03, 0.0005, -0.0009, 0],
  };
  const heading = 2.4;
  const tilt = 0.45;
  const position = [-0.18, 0.14, 1];
  const side = 0.16;
  const dimensions = { width: 0.27, front: 0.31, rear: 0.25 };
  const project = ([right, back]) => {
    const horizontal = position[0] + Math.cos(heading) * right - Math.sin(heading) * Math.cos(tilt) * back;
    const vertical = position[1] + Math.sin(heading) * right + Math.cos(heading) * Math.cos(tilt) * back;
    const depth = position[2] + Math.sin(tilt) * back;
    const x = horizontal / depth;
    const y = vertical / depth;
    const squaredRadius = x * x + y * y;
    const [k1, k2, p1, p2] = camera.distortion;
    const radial = 1 + k1 * squaredRadius + k2 * squaredRadius ** 2;
    const dx = x * radial + 2 * p1 * x * y + p2 * (squaredRadius + 2 * x * x);
    const dy = y * radial + p1 * (squaredRadius + 2 * y * y) + 2 * p2 * x * y;
    return { x: (camera.fx * dx + camera.cx) / camera.width, y: (camera.fy * dy + camera.cy) / camera.height };
  };
  const halfSide = side / 2;
  const corners = [
    [-halfSide, -halfSide], [halfSide, -halfSide], [halfSide, halfSide], [-halfSide, halfSide],
  ].map(project);
  const tag = { corners };
  const pose = estimateTagPose(tag, side, camera);
  assert.ok(pose);
  assert.deepEqual(estimateTagPosition(tag, side, camera), pose.position);
  for (const [axis, expected] of position.entries()) assert.ok(Math.abs(pose.position[axis] - expected) < 0.002);

  const halfWidth = dimensions.width / 2;
  const footprint = projectRoverFootprint(pose, camera, dimensions);
  assert.ok(footprint);
  const expected = [
    [-halfWidth, -dimensions.front], [halfWidth, -dimensions.front],
    [halfWidth, dimensions.rear], [-halfWidth, dimensions.rear],
  ].map(project);
  for (const [index, point] of footprint.entries()) {
    const deltaX = (point.x - expected[index].x) * camera.width;
    const deltaY = (point.y - expected[index].y) * camera.height;
    assert.ok(Math.hypot(deltaX, deltaY) < 1);
  }
  assert.equal(projectRoverFootprint(pose, camera, { ...dimensions, width: 0 }), null);
  assert.equal(projectRoverFootprint({ ...pose, position: [0, 0, -1] }, camera, dimensions), null);
});
