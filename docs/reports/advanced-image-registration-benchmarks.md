# Advanced Image Registration — Synthetic Accuracy & Benchmarks

- Generated: 2026-12-26T18:17:55.030Z
- Node: v24.22.3
- Platform: win32 x64
- CPU: AMD Ryzen 5 5600 6-Core Processor              
- Ground truth: deterministic analytic fields in `shared/src/registrationFixtures.ts`
- Fixtures: 320×240 IC-like synthetic micrographs, 24 fit + 6 check landmarks
- Field error: 682 interior moving-space samples at 8 px spacing vs analytic truth

## Accuracy against independent ground truth

| Scenario | Model | Field RMSE (px) | Field P95 (px) | Field max (px) | Fit RMS (px) | Check RMS (px) | Fit ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| affine | translation | 3.052 | 5.710 | 7.294 | 4.248 | 2.562 | 0.005 |
| affine | similarity | 2.085 | 3.073 | 3.542 | 2.943 | 1.703 | 0.009 |
| affine | affine | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.006 |
| affine | homography | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.091 |
| affine | polynomial2 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.044 |
| affine | polynomial3 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.040 |
| affine | tps | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.190 |
| affine | piecewiseAffine | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.189 |
| homography | translation | 6.798 | 11.947 | 15.984 | 9.424 | 6.087 | 0.002 |
| homography | similarity | 3.983 | 6.575 | 7.896 | 5.715 | 3.201 | 0.003 |
| homography | affine | 2.598 | 3.310 | 5.431 | 3.673 | 2.462 | 0.001 |
| homography | homography | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.060 |
| homography | polynomial2 | 0.092 | 0.138 | 0.151 | 0.124 | 0.095 | 0.032 |
| homography | polynomial3 | 0.004 | 0.006 | 0.007 | 0.004 | 0.004 | 0.031 |
| homography | tps | 0.183 | 0.370 | 0.421 | 0.000 | 0.232 | 0.067 |
| homography | piecewiseAffine | 0.491 | 0.849 | 1.124 | 0.000 | 0.835 | 0.079 |
| nonlinear | translation | 4.673 | 7.023 | 8.184 | 5.951 | 3.994 | 0.001 |
| nonlinear | similarity | 4.663 | 7.036 | 8.233 | 5.945 | 3.984 | 0.002 |
| nonlinear | affine | 1.289 | 1.946 | 2.128 | 1.585 | 1.332 | 0.001 |
| nonlinear | homography | 0.961 | 1.503 | 1.581 | 1.230 | 0.937 | 0.077 |
| nonlinear | polynomial2 | 0.561 | 0.754 | 0.813 | 0.496 | 0.632 | 0.028 |
| nonlinear | polynomial3 | 0.014 | 0.020 | 0.024 | 0.005 | 0.011 | 0.028 |
| nonlinear | tps | 0.154 | 0.275 | 0.321 | 0.000 | 0.190 | 0.084 |
| nonlinear | piecewiseAffine | 0.343 | 0.555 | 0.620 | 0.000 | 0.490 | 0.076 |

## Model evaluation throughput

Measured on the nonlinear fixture (24 fit landmarks), 1000 sample points.

| Model | Forward µs/pt | Inverse µs/pt | Forward Mpt/s | Inverse Mpt/s |
| --- | ---: | ---: | ---: | ---: |
| translation | 0.082 | 0.185 | 12.13 | 5.39 |
| similarity | 0.074 | 0.328 | 13.46 | 3.05 |
| affine | 0.074 | 0.267 | 13.52 | 3.75 |
| homography | 0.037 | 0.202 | 27.04 | 4.96 |
| polynomial2 | 0.088 | 1.177 | 11.38 | 0.85 |
| polynomial3 | 0.093 | 1.018 | 10.78 | 0.98 |
| tps | 0.375 | 5.277 | 2.67 | 0.19 |
| piecewiseAffine | 1.921 | 3.010 | 0.52 | 0.33 |

## Inverse-mapped renderer throughput

`renderInverseMappedBand` writes the full moving image into the reference frame.

| Fixture | Model | Interpolation | Size | ms/frame | MP/s | Written px |
| --- | --- | --- | --- | ---: | ---: | ---: |
| affine | affine | nearest | 320×240 | 30.24 | 2.54 | 72720 |
| affine | affine | bilinear | 320×240 | 33.24 | 2.31 | 72720 |
| affine | affine | bicubic | 320×240 | 69.53 | 1.10 | 72720 |
| homography | homography | nearest | 320×240 | 29.28 | 2.62 | 71978 |
| homography | homography | bilinear | 320×240 | 35.34 | 2.17 | 71978 |
| homography | homography | bicubic | 320×240 | 68.62 | 1.12 | 71978 |
| nonlinear | tps | nearest | 320×240 | 406.48 | 0.19 | 73194 |
| nonlinear | tps | bilinear | 320×240 | 403.77 | 0.19 | 73194 |
| nonlinear | tps | bicubic | 320×240 | 437.36 | 0.18 | 73194 |
| affine | affine | bilinear | 640×480 | 134.20 | 2.29 | 298014 |

