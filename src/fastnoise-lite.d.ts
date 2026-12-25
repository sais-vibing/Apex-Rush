/** Minimal typings: the npm package ships plain JS. Extend as more of the API is used. */
declare module 'fastnoise-lite' {
  export default class FastNoiseLite {
    static NoiseType: Record<'OpenSimplex2' | 'OpenSimplex2S' | 'Cellular' | 'Perlin' | 'ValueCubic' | 'Value', string>;
    static FractalType: Record<'None' | 'FBm' | 'Ridged' | 'PingPong', string>;
    constructor(seed?: number);
    SetSeed(seed: number): void;
    SetFrequency(frequency: number): void;
    SetNoiseType(type: string): void;
    SetFractalType(type: string): void;
    SetFractalOctaves(octaves: number): void;
    GetNoise(x: number, y: number, z?: number): number;
  }
}
