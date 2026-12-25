import { Color, Vector3 } from 'three';

/** Direction from the world towards the sun. Behind and to the right of the grid, over the forest. */
export const SUN_DIRECTION = new Vector3(-0.36, 0.64, -0.68).normalize();
export const SUN_COLOR = 0xffe6c2;
export const SUN_INTENSITY = 5.2;
/** Linear-space haze. Distance fog and the horizon must match, or distant hills get an outline. */
export const HAZE = new Color(0.56, 0.68, 0.8);
