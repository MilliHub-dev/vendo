// onnxruntime-node 1.20.1 ships without its type file; this covers the parts cutout.ts uses.
declare module 'onnxruntime-node' {
  export class Tensor {
    constructor(type: 'float32', data: Float32Array, dims: readonly number[]);
  }
  export const InferenceSession: { create(path: string, options?: Record<string, unknown>): Promise<unknown> };
}
