import type { CameraRegion } from '../camera-region.js';

/** A package-local callback helper. The device SDK and previously tested packages stay independent
 * of the operator's current workspace selection. Both constants are serialized data. */
export function regionCallback(camera: string, region: CameraRegion): string {
  return `"""Saved FrameLab region. Input points are pixels in the uncropped source image."""
from math import isfinite

CAMERA = ${JSON.stringify(camera)}
REGION = ${JSON.stringify(region)}


def applies_to(frame):
    width, height = REGION["source"]
    return (frame.ref.camera == CAMERA and frame.source_width * height == frame.source_height * width)


def contains_source_point(frame, x, y):
    """Include points on the border; reject a different camera or source aspect ratio."""
    if not applies_to(frame) or not isfinite(x) or not isfinite(y):
        return False
    u, v = x / frame.source_width, y / frame.source_height
    if REGION["kind"] == "circle":
        cx, cy = REGION["center"]
        dx = (u - cx) / REGION["radiusX"]
        dy = (v - cy) / REGION["radiusY"]
        return dx * dx + dy * dy <= 1 + 1e-12

    polygon = REGION["points"]
    inside = False
    ax, ay = polygon[-1]
    for bx, by in polygon:
        cross = (bx - ax) * (v - ay) - (by - ay) * (u - ax)
        if (abs(cross) <= 1e-12 and min(ax, bx) - 1e-12 <= u <= max(ax, bx) + 1e-12
                and min(ay, by) - 1e-12 <= v <= max(ay, by) + 1e-12):
            return True
        if (ay > v) != (by > v) and u < ax + (v - ay) * (bx - ax) / (by - ay):
            inside = not inside
        ax, ay = bx, by
    return inside
`;
}
