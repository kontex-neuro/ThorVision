"""Exercise the package-local helper a real MCP authoring request returned."""
import sys

from thorvision_sdk.contract import Frame, FrameRef, FrameResult, Transform

sys.path.insert(0, sys.argv[1])
from framelab_region import REGION, applies_to, contains_source_point


class Processor:
    def process(self, frame):
        source_point = frame.transform.to_source(*frame.pixel(0, 0)[:2])
        return FrameResult(diagnostics={
            "applicable": applies_to(frame),
            "inside": contains_source_point(frame, *source_point),
        })


def check(x, y, expected, *, camera="cam", source=(800, 400), applicable=True):
    # The processing image uses a quarter scale and a small top/left pad.
    transform = Transform(0.25, 0.25, 2, 3)
    pixels = bytearray(220 * 120 * 3)
    pixels[:2] = bytes(map(int, transform.from_source(x, y)))
    frame = Frame.from_rgb(pixels, 220, 120, FrameRef(camera, "epoch", 1),
                           source_width=source[0], source_height=source[1], transform=transform)
    assert Processor().process(frame).diagnostics == {"applicable": applicable, "inside": expected}


check(400, 200, True)
check(400, 200, False, camera="other camera", applicable=False)
check(400, 200, False, source=(800, 600), applicable=False)
check(200, 100, True, source=(400, 200))
if sys.argv[2] == "square":
    assert REGION["kind"] == "polygon"
    width, height = REGION["source"]
    corners = [(round(u * width), round(v * height)) for u, v in REGION["points"]]
    assert corners == [(320, 120), (480, 120), (480, 280), (320, 280)]
    assert corners[1][0] - corners[0][0] == corners[3][1] - corners[0][1] == 160
    for x, y in [*corners, (320, 200), (480, 200), (400, 120), (400, 280)]:
        check(x, y, True)
    for x, y in [(316, 200), (484, 200), (400, 116), (400, 284)]:
        check(x, y, False)
    check(240, 100, True, source=(400, 200))
    check(244, 100, False, source=(400, 200))
elif REGION["kind"] == "circle":
    check(500, 200, True)
    check(400, 300, True)
    check(400, 304, False)
    check(488, 288, False)
else:
    check(320, 80, True)
    check(560, 200, True)
    check(316, 200, False)
    check(400, 284, False)
