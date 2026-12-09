# /// script
# requires-python = ">=3.12"
# dependencies = ["mlx-vlm==0.8.3", "pillow"]
# ///
"""Test LocateAnything on a saved image with `uv run vision/locate-anything/locate_anything.py IMAGE QUERY`.

The Apple Silicon MLX runtime downloads the checkpoint to the Hugging Face
cache on first use. Set HF_HUB_OFFLINE=1 to reuse it without network access.
"""

import argparse
import json
import re
from http.server import BaseHTTPRequestHandler, HTTPServer
from io import BytesIO
from pathlib import Path
from time import perf_counter

MODEL_ID = "mlx-community/LocateAnything-3B-4bit"
ROVER_QUERY = "RC buggy with a black-and-white square marker on top"
MAX_FRAME_BYTES = 1024 * 1024
BOX_PATTERN = re.compile(r"<box>\s*<(\d+)>\s*<(\d+)>\s*<(\d+)>\s*<(\d+)>\s*</box>")


def load_detector(query, *, generation_mode="hybrid"):
    from mlx_vlm import load
    from mlx_vlm.prompt_utils import apply_chat_template
    from mlx_vlm.utils import prepare_inputs

    model, processor = load(MODEL_ID)
    prompt = apply_chat_template(
        processor,
        model.config,
        f"Locate all the instances that matches the following description: {query}.",
        num_images=1,
    )

    def detect(image):
        inputs = prepare_inputs(processor, images=[image], prompts=prompt)
        input_ids = inputs.pop("input_ids")
        inputs.pop("attention_mask", None)
        tokens = model.pbd_generate(input_ids, generation_mode=generation_mode, max_tokens=256, **inputs)
        response = processor.decode(tokens, skip_special_tokens=False)
        boxes = []
        for match in BOX_PATTERN.findall(response):
            left, top, right, bottom = map(int, match)
            if 0 <= left < right <= 1000 and 0 <= top < bottom <= 1000:
                boxes.append({
                    "x": left / 1000,
                    "y": top / 1000,
                    "width": (right - left) / 1000,
                    "height": (bottom - top) / 1000,
                })
        return boxes, response

    return detect


def serve_camera():
    from PIL import Image

    class CameraHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            if self.path != "/api/vision/locate-anything":
                self.send_error(404)
                return
            if self.headers.get_content_type() != "image/jpeg":
                self.send_error(415, "Expected a JPEG frame")
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= MAX_FRAME_BYTES:
                    self.send_error(413, "Invalid frame size")
                    return
                self.connection.settimeout(5)
                with Image.open(BytesIO(self.rfile.read(size)), formats=["JPEG"]) as source:
                    if max(source.size) > 640:
                        self.send_error(413, "Frame exceeds 640 pixels on its longest side")
                        return
                    image = source.convert("RGB")
            except (OSError, ValueError, Image.DecompressionBombError):
                self.send_error(400, "Could not read frame")
                return

            try:
                boxes, _ = detect(image)
            except Exception as error:
                self.log_error("LocateAnything inference failed: %s", error)
                self.send_error(500, "LocateAnything inference failed")
                return

            payload = json.dumps({"boxes": boxes}).encode("utf-8")
            try:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def log_request(self, code="-", size="-"):
            if code != 200:
                super().log_request(code, size)

    with HTTPServer(("127.0.0.1", 8765), CameraHandler) as server:
        print("Loading LocateAnything…", flush=True)
        detect = load_detector(ROVER_QUERY, generation_mode="fast")
        print("LocateAnything camera service ready at http://127.0.0.1:8765", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def main():
    parser = argparse.ArgumentParser(description="Locate objects in a saved image by description.")
    parser.add_argument("image", type=Path, nargs="?", help="Path to a local image")
    parser.add_argument("query", nargs="?", help='Object description, e.g. "remote-controlled off-road truck"')
    parser.add_argument("--serve", action="store_true", help="Run the local browser camera service")
    args = parser.parse_args()
    if args.serve:
        if args.image or args.query is not None:
            parser.error("--serve takes no image or query")
        serve_camera()
        return
    if args.image is None or args.query is None:
        parser.error("Provide an image and query, or use --serve.")
    if not args.image.is_file():
        parser.error(f"Image file does not exist: {args.image}")
    if not args.query.strip():
        parser.error("Provide a nonempty object description.")

    from PIL import Image, ImageOps

    try:
        with Image.open(args.image) as source:
            image = ImageOps.exif_transpose(source).convert("RGB")
    except (OSError, ValueError) as error:
        parser.error(f"Could not read image: {error}")

    detect = load_detector(args.query.strip())
    start = perf_counter()
    boxes, response = detect(image)
    inference_ms = round((perf_counter() - start) * 1000)
    pixel_boxes = [
        {
            "left": round(box["x"] * image.width, 2),
            "top": round(box["y"] * image.height, 2),
            "right": round((box["x"] + box["width"]) * image.width, 2),
            "bottom": round((box["y"] + box["height"]) * image.height, 2),
        }
        for box in boxes
    ]

    print(json.dumps({
        "image": str(args.image),
        "query": args.query,
        "image_size": {"width": image.width, "height": image.height},
        "boxes_pixels": pixel_boxes,
        "inference_ms": inference_ms,
        "model_response": response,
    }, indent=2))


if __name__ == "__main__":
    main()
