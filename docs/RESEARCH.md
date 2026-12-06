# Research notes

fframes-client turns still images into video entirely in the browser. Each effect is grounded in published computer-vision and graphics research, then simplified to run as plain JavaScript on a CPU, with no server and no trained network (except the optional depth model).
This page lists what each paper contributes, what we took from it, and where we deliberately simplified.

| Effect in fframes | Paper | What we use | What we simplify |
|---|---|---|---|
| 3D parallax | Niklaus et al., *3D Ken Burns Effect from a Single Image*, ACM TOG 2019 | Depth-driven camera motion with parallax; automatic camera mode (`auto-3d`); dolly zoom | Layered depth slices + per-layer camera instead of a point cloud renderer |
| Background fill behind moving layers | Shih et al., *3D Photography using Context-aware Layered Depth Inpainting*, CVPR 2020 | Layered representation, and the need to synthesise content in disoccluded regions | Push-pull diffusion fill per depth band instead of a learned inpainting network |
| Depth | Depth Anything V2 (via transformers.js) | Monocular depth for user photos, run locally | Offline heuristic fallback (position + texture) when the model can't load |
| Sequence morphing | Jiang et al., *Super SloMo*, CVPR 2018 | Intermediate flows from bidirectional flow (eq. 4) and visibility-weighted fusion | Hand-written flow and consistency-based visibility instead of a refinement U-Net |
| Occlusion detection | Forward-backward consistency (e.g. Sundaram et al., ECCV 2010; used widely in self-supervised flow) | A pixel is visible if A→B→A returns to it | Soft visibility `1/(1+e²/σ²)` |
| Optical flow | Kroeger et al., *Fast Optical Flow using Dense Inverse Search*, ECCV 2016 | Coarse-to-fine patch search with aggregation, built for CPU speed | Exhaustive small-radius block search (no inverse-compositional step or variational refinement) |
| Large motion between stills | Reda et al., *FILM: Frame Interpolation for Large Motion*, ECCV 2022; Huang et al., *RIFE*, ECCV 2022 | The motivation: near-duplicate photos have large motion, so coarse-to-fine matters | No neural network; these are the upgrade path (see below) |
| Living photo | Holynski et al., *Animating Pictures with Eulerian Motion Fields*, CVPR 2021 | A static velocity field animates fluids; symmetric looping makes it seamless | User-defined field (mask + direction) instead of a predicted one; pixel gathering instead of deep-feature splatting |
| Motion blur | Classic 180° shutter sub-frame accumulation | Average N sub-frames over half the frame interval | None |

## 1. 3D Ken Burns → parallax, `auto-3d`, `dolly-zoom`

Niklaus et al. describe a framework that synthesises the 3D Ken Burns effect from a single image. It
supports a fully automatic mode and an interactive mode where the user controls the camera.
Their pipeline estimates depth, builds a point cloud, renders it along the camera path, and inpaints
disocclusions.

What fframes does (`render/parallax.js`, `core/timeline.js`):
- Slices the image into up to 6 depth bands chosen by 1-D k-means on the depth histogram, so cuts
  fall between surfaces (v0.7). A silhouette guard band from eroded and dilated depth keeps
  anti-aliased edge pixels out of both layers, and they are re-synthesised instead. Each band gets its own camera: near bands pan and zoom further (`parallaxLayer`).
- **Auto 3D** (`motion('auto-3d')`): the automatic mode is approximated by pushing in toward the
  centroid of the nearest 12% of depth (`focusFromDepth`), with an offset bounded by the overscan
  margin. That bound is unit-tested, so no frame ever shows an edge.
- **Dolly zoom**: far bands take the zoom while near bands hold their size, the "Vertigo" look that
  needs depth to work at all.

## 2. Layered depth inpainting → band-only push-pull

Shih et al. point out that naive depth-based warping either leaves gaps or stretches content at
disocclusions. They propose a layered depth image and a learned inpainting model for the hidden regions.
fframes keeps the layered idea and fills each band's holes with push-pull diffusion, using only
that band's own pixels. A revealed area therefore continues the surface behind it rather than leaking sky.
The paper also notes that diffusion inpainting looks "too smooth" compared to learned
synthesis. That is our known quality gap for large disocclusions.

## 3. Super SloMo + forward-backward consistency → occlusion-aware morph

Super SloMo combines bidirectional flows linearly at each time step, then refines them and predicts
soft visibility maps. Applying the visibility maps before fusion keeps occluded pixels out of the
interpolated frame.

fframes (`render/morph.js`):
- Computes flow A→B **and** B→A (coarse-to-fine block matching on locally contrast-normalised
  grayscale, so time-lapse lighting changes don't break matching).
- Intermediate flows use Super SloMo's eq. 4:
  `F(t→0) = −(1−t)t·F(0→1) + t²·F(1→0)` and `F(t→1) = (1−t)²·F(0→1) − t(1−t)·F(1→0)`.
- Visibility comes from forward-backward consistency: following A→B then B→A should return to the
  start pixel. Where it doesn't, the pixel is occluded in the other frame.
- Fusion: `I(t) = [(1−t)·V₀·A(x+F(t→0)) + t·V₁·B(x+F(t→1))] / [(1−t)·V₀ + t·V₁]`.

## 4. Eulerian motion fields → living photos

Holynski et al. observe that fluid motion such as water, smoke and clouds is well approximated by a
static Eulerian velocity field. Their method predicts that field with an image-to-image network,
warps deep features along it, and uses symmetric splatting so the output loops seamlessly.

fframes (`render/living.js`):
- The velocity field is **user-specified**: a painted or depth-derived mask, a direction and a speed. No model is needed.
- Symmetric looping: `I(τ) = (1−τ/L)·I₀(x − τv) + (τ/L)·I₀(x + (L−τ)v)`. At τ = 0 and τ = L both terms
  equal the still image, so the loop has no seam (unit-tested).
- "Sky from depth" builds the mask automatically from far depth, and the brush refines it.
- **Mask-aware sampling** (v0.7): each advected copy is weighted by the mask at its *source*
  position, so only fluid flows into fluid. Static objects outside the mask (the sun, lamps,
  shorelines) can't be dragged into the moving area. This plays the role that per-pixel splatting
  weights play in the paper.

## 5. Optical flow speed (DIS)

Kroeger et al.'s DIS achieves very low time complexity using inverse search for patch
correspondences, multi-scale aggregation into a dense field, and variational refinement.
fframes uses the same coarse-to-fine, patch-based structure on a 160 px working image, with a
parabolic sub-pixel fit of the matching cost at every level (v0.7), which costs about
80 ms per direction per frame pair in JavaScript. Flows are resolution-independent and pre-computed in the background.
Porting DIS's inverse-compositional search and variational refinement is the main speed and quality
upgrade available for the morph.

## Upgrade paths (still client-only)

- **Neural interpolation (RIFE / FILM)** via ONNX Runtime Web or transformers.js on WebGPU, as an
  optional download like the depth model. FILM is designed for near-duplicate photos with large motion,
  which matches fframes' image sequences.
- **Predicted motion fields** (Holynski) instead of painted ones.
- **Learned inpainting** (Shih) for wide disocclusions in strong parallax.

## References

- S. Niklaus, L. Mai, J. Yang, F. Liu. *3D Ken Burns Effect from a Single Image.* ACM TOG 38(6), 2019. https://arxiv.org/abs/1909.05483
- M.-L. Shih, S.-Y. Su, J. Kopf, J.-B. Huang. *3D Photography using Context-aware Layered Depth Inpainting.* CVPR 2020. https://arxiv.org/abs/2004.04727
- H. Jiang, D. Sun, V. Jampani, M.-H. Yang, E. Learned-Miller, J. Kautz. *Super SloMo: High Quality Estimation of Multiple Intermediate Frames for Video Interpolation.* CVPR 2018. https://arxiv.org/abs/1712.00080
- A. Holynski, B. Curless, S. M. Seitz, R. Szeliski. *Animating Pictures with Eulerian Motion Fields.* CVPR 2021. https://arxiv.org/abs/2011.15128
- T. Kroeger, R. Timofte, D. Dai, L. Van Gool. *Fast Optical Flow using Dense Inverse Search.* ECCV 2016. https://arxiv.org/abs/1603.03590
- F. Reda, J. Kontkanen, E. Tabellion, D. Sun, C. Pantofaru, B. Curless. *FILM: Frame Interpolation for Large Motion.* ECCV 2022. https://arxiv.org/abs/2202.04901
- Z. Huang, T. Zhang, W. Heng, B. Shi, S. Zhou. *Real-Time Intermediate Flow Estimation for Video Frame Interpolation (RIFE).* ECCV 2022. https://arxiv.org/abs/2011.06294
