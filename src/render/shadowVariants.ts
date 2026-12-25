import { BackSide, DoubleSide, FrontSide, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry } from 'three';
import { LAYER } from './layers';

/**
 * three draws every shadow with one shared material, and picks its shader again whenever the pass goes from
 * a plain mesh to an instanced one or back, using the face side of whatever comes next. Which combinations
 * turn up depends on what is in range, so a new one could compile in the middle of a race. Drawing this
 * group once brings up all of them. Alternating plain and instanced is the point.
 */
export const createShadowVariants = (): { group: Group; dispose(): void } => {
  const group = new Group();
  const speck = new PlaneGeometry(0.001, 0.001);
  const materials = [FrontSide, BackSide, DoubleSide].map((side) => new MeshBasicMaterial({ side }));
  const instanced = materials.map((m) => new InstancedMesh(speck, m, 1));
  for (const m of instanced) m.setMatrixAt(0, new Matrix4());
  group.add(new InstancedMesh(speck, materials[0], 1), ...materials.flatMap((m, i) => [new Mesh(speck, m), instanced[i]!]));
  for (const o of group.children) {
    o.castShadow = true;
    o.layers.set(LAYER.shadow);
  }
  return {
    group,
    dispose() {
      group.removeFromParent();
      speck.dispose();
      for (const o of group.children) if (o instanceof InstancedMesh) o.dispose();
      for (const m of materials) m.dispose();
    },
  };
};
