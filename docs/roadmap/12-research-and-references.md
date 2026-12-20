# Research register

[Roadmap](00-master-plan.md) · Reviewed 20 December 2026. These are candidates for local experiments. No new weights have been installed, converted or timed.

## Which experiments earn their cost?

| Question | Start here | Compare only if needed |
|---|---|---|
| Which car did I select? | Existing mask and replay appearance features | [DINOv2 pretrained features](https://github.com/facebookresearch/dinov2) for reference-image retrieval. Similar shells may remain indistinguishable. |
| Did the phone move? | [OpenCV calibration](https://docs.opencv.org/3.4.20/dc/dbb/tutorial_py_calibration.html) and [robust planar tracking](https://docs.opencv.org/4.13.0/dc/d16/tutorial_akaze_tracking.html) | [ORB-SLAM3](https://github.com/UZ-SLAMLab/ORB_SLAM3) for parallax and revisits. Evaluate native build cost and GPL-3.0 terms before integration. |
| Can we estimate meters? | Current [Depth Anything V2](https://github.com/DepthAnything/Depth-Anything-V2) relative output as a control | [Metric Small variants](https://github.com/DepthAnything/Depth-Anything-V2/blob/main/metric_depth/README.md) for Hypersim indoor and Virtual KITTI outdoor. Compare [Apple Depth Pro](https://github.com/apple/ml-depth-pro) for metric predictions and focal estimation. |
| What is the surface? | [SegFormer-B0 ADE20K](https://huggingface.co/nvidia/segformer-b0-finetuned-ade-512-512) and its [label mapping](https://huggingface.co/nvidia/segformer-b0-finetuned-ade-512-512/blob/main/config.json) | [OFFSEG](https://github.com/kasiv008/OFFSEG) advertises pretrained RUGD weights. Verify availability, terms and viewpoint transfer before adoption. |
| How much 3D is useful? | Height grid, raised obstacles and confidence | [Open3D volumetric integration](https://github.com/isl-org/Open3D/blob/main/docs/tutorial/t_reconstruction_system/integration.rst) needs consistent depth and poses. Avoid a dense mesh unless it improves clearance decisions. |

A [study of metric scale in visual-inertial odometry](https://arxiv.org/abs/2603.26740) discusses the monocular scale problem. Phone video files cannot be assumed to provide synchronized inertial measurements. Known car dimensions, calibration and learned depth should be evaluated as independent sources with different failure modes.

## Adoption rules

1. Check upstream terms for source, weights and redistribution separately. Record exact repository revision, checkpoint digest, input normalization, label map and device backend.
2. Run a local reference version on identical timestamps. Compare the same model after conversion before attributing changes to model quality. Do not assume Apple Silicon acceleration from a model's publisher.
3. Evaluate held-out clips under concurrent load. Prefer the existing implementation when the extra model fails to improve measured navigation. No cloud inference, remote training or automatic upload.
4. Keep the phone path independent of ARKit. A future drone supplies different metadata. Use [DJI evidence and prerequisites](08-drone-integration.md) for connectivity and the [hardware gate](10-autonomous-driving.md) for physical operation.

## Deferred questions

Exact DJI variant, controller, Android availability, registration conditions and rover electronics remain open until the inventory arrives. Vehicle dimensions and reference views are inputs to the optional presets. Device-specific performance, model licenses for the intended distribution and achievable marker-free accuracy require experiments or verification. None is assumed solved.
