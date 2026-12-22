import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Scene3DStudioPanel } from "../features/scene3d/Scene3DStudioPanel";
import {
  computeCameraEye,
  computeMeshBounds,
  createCubeMesh,
  DEFAULT_CAMERA_3D,
  DEFAULT_LIGHTING_RIG_3D,
  DEFAULT_MATERIAL_3D,
  orbitCamera,
  panCamera,
  parseGlbMesh,
  parseGltfMesh,
  parseObjMesh,
  parseStlMesh,
  shadeSurfacePoint,
  zoomCamera,
} from "../features/scene3d/scene3dMath";
import { buildScene3DRenderPlan, renderScene3DToCanvas } from "../features/scene3d/scene3dRenderer";
import {
  evaluateScene3DAtTime,
  getScene3DState,
  scene3dActions,
} from "../features/scene3d/scene3dStore";

/**
 * glTF 2.0 仕様準拠の最小有効 `.glb` バイナリ（12B ヘッダ + JSON チャンク + BIN チャンク）を生成する。
 */
function buildMinimalValidGlb(params: {
  meshName: string;
  positions: readonly number[];
  indices: readonly number[];
}): Uint8Array {
  const posBytes = new Uint8Array(new Float32Array(params.positions).buffer);
  const idxBytes = new Uint8Array(new Uint16Array(params.indices).buffer);

  // BIN バッファ（4 バイト境界アライン）
  const rawBinLen = posBytes.byteLength + idxBytes.byteLength;
  const paddedBinLen = Math.ceil(rawBinLen / 4) * 4;
  const binChunk = new Uint8Array(paddedBinLen);
  binChunk.set(posBytes, 0);
  binChunk.set(idxBytes, posBytes.byteLength);

  const gltfJson = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: paddedBinLen }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.byteLength },
      { buffer: 0, byteOffset: posBytes.byteLength, byteLength: idxBytes.byteLength },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126, // FLOAT
        count: params.positions.length / 3,
        type: "VEC3",
      },
      {
        bufferView: 1,
        componentType: 5123, // UNSIGNED_SHORT
        count: params.indices.length,
        type: "SCALAR",
      },
    ],
    meshes: [
      {
        name: params.meshName,
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }],
      },
    ],
  };

  const jsonRaw = new TextEncoder().encode(JSON.stringify(gltfJson));
  const paddedJsonLen = Math.ceil(jsonRaw.byteLength / 4) * 4;
  const jsonChunk = new Uint8Array(paddedJsonLen);
  jsonChunk.fill(0x20); // JSON チャンクパディングは空白（0x20）
  jsonChunk.set(jsonRaw, 0);

  const totalLength = 12 + 8 + paddedJsonLen + 8 + paddedBinLen;
  const glb = new Uint8Array(totalLength);
  const view = new DataView(glb.buffer);

  // Header
  view.setUint32(0, 0x46546c67, true); // "glTF"
  view.setUint32(4, 2, true); // version 2
  view.setUint32(8, totalLength, true);

  // Chunk 0: JSON
  view.setUint32(12, paddedJsonLen, true);
  view.setUint32(16, 0x4e4f534a, true); // "JSON"
  glb.set(jsonChunk, 20);

  // Chunk 1: BIN
  const binHeaderOffset = 20 + paddedJsonLen;
  view.setUint32(binHeaderOffset, paddedBinLen, true);
  view.setUint32(binHeaderOffset + 4, 0x004e4942, true); // "BIN\0"
  glb.set(binChunk, binHeaderOffset + 8);

  return glb;
}

describe("シナリオ: 3D 空間スタジオ（OBJ/GLB 読込・3D立体文字・カメラ/照明・キーフレーム・実描画）", () => {
  beforeEach(() => {
    scene3dActions.reset();
  });

  it("制作者が Wavefront .obj モデル（四角面・v/vt/vn・負インデックス含む）を読み込んで 3D シーンへ配置できる", () => {
    const pyramidObj = [
      "# Sample Pyramid OBJ",
      "o StudioPyramid",
      "v -1.0 0.0 1.0",
      "v 1.0 0.0 1.0",
      "v 1.0 0.0 -1.0",
      "v -1.0 0.0 -1.0",
      "v 0.0 2.0 0.0",
      "vt 0.0 0.0",
      "vn 0.0 1.0 0.0",
      // 底面は四角形（2三角形へ扇状分割される）
      "f 1/1/1 4/1/1 3/1/1 2/1/1",
      // 側面は負の相対インデックス混在
      "f 1 2 5",
      "f 2 3 5",
      "f -3 -2 -1",
      "f 4 1 5",
    ].join("\n");

    const parsed = parseObjMesh(pyramidObj);
    expect(parsed.name).toBe("StudioPyramid");
    expect(parsed.vertices).toHaveLength(5);
    expect(parsed.triangles).toHaveLength(6);

    const imported = scene3dActions.importObjText(pyramidObj, "pyramid.obj");
    const state = getScene3DState();
    expect(imported.kind).toBe("imported_obj");
    expect(imported.sourceFileName).toBe("pyramid.obj");
    expect(state.selectedObjectId).toBe(imported.id);
    expect(state.lastError).toBeNull();

    const bounds = computeMeshBounds(imported.mesh);
    expect(Math.max(bounds.size.x, bounds.size.y, bounds.size.z)).toBeCloseTo(2.2, 2);

    // 不正な OBJ テキストではエラーを通知し、既存シーンを壊さない
    expect(() => scene3dActions.importObjText("# empty obj without geometry", "bad.obj")).toThrow();
    expect(getScene3DState().lastError).toContain("OBJ");
  });

  it("制作者が glTF 2.0 バイナリ（.glb）モデルを読み込んでメッシュ頂点と三角形を復元できる", () => {
    const glbBytes = buildMinimalValidGlb({
      meshName: "FusionTetrahedron",
      positions: [
        0,
        1.2,
        0, // top
        -1.0,
        0,
        0.8, // front-left
        1.0,
        0,
        0.8, // front-right
        0,
        0,
        -1.0, // back
      ],
      indices: [0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2],
    });

    const directMesh = parseGlbMesh(glbBytes);
    expect(directMesh.name).toBe("FusionTetrahedron");
    expect(directMesh.vertices).toHaveLength(4);
    expect(directMesh.triangles).toHaveLength(4);

    const imported = scene3dActions.importGlbBytes(glbBytes, "tetra.glb");
    expect(imported.kind).toBe("imported_glb");
    expect(imported.name).toBe("FusionTetrahedron");
    expect(imported.mesh.triangles).toHaveLength(4);
    expect(getScene3DState().statusMessage).toContain("GLB 読み込み完了");

    // 不正マジックのバイナリは安全に拒否される
    const broken = new Uint8Array(24);
    expect(() => scene3dActions.importGlbBytes(broken, "broken.glb")).toThrow();
    expect(getScene3DState().lastError).toContain("マジックナンバー");
  });

  it("制作者が Binary STL（先頭 solid ヘッダ含む）・ASCII STL・埋め込み .gltf モデルをエラーなく読み込み、外部 .bin 参照 .gltf は分かりやすく案内される (Issue #388)", () => {
    // 1. Binary STL（先頭 80B ヘッダが意図的に "solid " で始まる実運用エッジケース）
    const binaryTris: ReadonlyArray<{
      normal: readonly [number, number, number];
      v0: readonly [number, number, number];
      v1: readonly [number, number, number];
      v2: readonly [number, number, number];
    }> = [
      { normal: [0, 0, 1], v0: [0, 0, 0], v1: [1, 0, 0], v2: [0, 1, 0] },
      { normal: [0, 1, 0], v0: [0, 0, 0], v1: [0, 0, 1], v2: [1, 0, 0] },
      { normal: [1, 0, 0], v0: [0, 0, 0], v1: [0, 1, 0], v2: [0, 0, 1] },
      { normal: [1, 1, 1], v0: [1, 0, 0], v1: [0, 0, 1], v2: [0, 1, 0] },
    ];
    const binStl = new Uint8Array(84 + binaryTris.length * 50);
    const headerBytes = new TextEncoder().encode("solid BinaryWithSolidPrefix");
    binStl.set(headerBytes, 0);
    const binView = new DataView(binStl.buffer);
    binView.setUint32(80, binaryTris.length, true);
    binaryTris.forEach((tri, idx) => {
      const base = 84 + idx * 50;
      binView.setFloat32(base + 0, tri.normal[0], true);
      binView.setFloat32(base + 4, tri.normal[1], true);
      binView.setFloat32(base + 8, tri.normal[2], true);
      binView.setFloat32(base + 12, tri.v0[0], true);
      binView.setFloat32(base + 16, tri.v0[1], true);
      binView.setFloat32(base + 20, tri.v0[2], true);
      binView.setFloat32(base + 24, tri.v1[0], true);
      binView.setFloat32(base + 28, tri.v1[1], true);
      binView.setFloat32(base + 32, tri.v1[2], true);
      binView.setFloat32(base + 36, tri.v2[0], true);
      binView.setFloat32(base + 40, tri.v2[1], true);
      binView.setFloat32(base + 44, tri.v2[2], true);
    });

    const parsedBinStl = parseStlMesh(binStl, "binary_tetra");
    expect(parsedBinStl.vertices).toHaveLength(4);
    expect(parsedBinStl.triangles).toHaveLength(4);

    const importedBinStl = scene3dActions.importStlBytes(binStl, "binary_tetra.stl");
    expect(importedBinStl.kind).toBe("imported_stl");
    expect(importedBinStl.sourceFileName).toBe("binary_tetra.stl");
    expect(importedBinStl.mesh.triangles).toHaveLength(4);
    expect(getScene3DState().lastError).toBeNull();
    expect(getScene3DState().statusMessage).toContain("STL 読み込み完了");

    // 2. ASCII STL
    const asciiStl = [
      "solid AsciiPrism",
      "  facet normal 0 0 1",
      "    outer loop",
      "      vertex 0 0 0",
      "      vertex 2 0 0",
      "      vertex 0 2 0",
      "    endloop",
      "  endfacet",
      "  facet normal 0 1 0",
      "    outer loop",
      "      vertex 0 0 0",
      "      vertex 0 0 2",
      "      vertex 2 0 0",
      "    endloop",
      "  endfacet",
      "endsolid AsciiPrism",
    ].join("\n");

    const asciiBytes = new TextEncoder().encode(asciiStl);
    const parsedAsciiStl = parseStlMesh(asciiBytes, "fallback");
    expect(parsedAsciiStl.name).toBe("AsciiPrism");
    expect(parsedAsciiStl.vertices).toHaveLength(4);
    expect(parsedAsciiStl.triangles).toHaveLength(2);

    const importedAsciiStl = scene3dActions.importStlBytes(asciiBytes, "prism.stl");
    expect(importedAsciiStl.kind).toBe("imported_stl");
    expect(importedAsciiStl.mesh.triangles).toHaveLength(2);
    expect(getScene3DState().lastError).toBeNull();

    // 3. Embedded .gltf JSON (data: URI buffer + node translation/scale transform)
    const posFloat = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const idxU16 = new Uint16Array([0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2]);
    const rawBuf = new Uint8Array(posFloat.byteLength + idxU16.byteLength);
    rawBuf.set(new Uint8Array(posFloat.buffer), 0);
    rawBuf.set(new Uint8Array(idxU16.buffer), posFloat.byteLength);
    let binaryStr = "";
    for (const byte of rawBuf) {
      binaryStr += String.fromCharCode(byte);
    }
    const base64Buf = btoa(binaryStr);
    const embeddedGltf = JSON.stringify({
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: "ScaledGltfNode", mesh: 0, translation: [10, 0, 0], scale: [2, 2, 2] }],
      buffers: [
        {
          uri: `data:application/octet-stream;base64,${base64Buf}`,
          byteLength: rawBuf.byteLength,
        },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: posFloat.byteLength },
        { buffer: 0, byteOffset: posFloat.byteLength, byteLength: idxU16.byteLength },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" },
        { bufferView: 1, componentType: 5123, count: 12, type: "SCALAR" },
      ],
      meshes: [
        {
          name: "EmbeddedGltfMesh",
          primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }],
        },
      ],
    });

    const parsedGltf = parseGltfMesh(embeddedGltf, "fallback");
    expect(parsedGltf.name).toBe("EmbeddedGltfMesh");
    expect(parsedGltf.vertices).toHaveLength(4);
    expect(parsedGltf.triangles).toHaveLength(4);
    // ノードの平行移動 (+10) と 2 倍スケールが頂点へ反映されていること
    expect(parsedGltf.vertices[0].x).toBeCloseTo(10, 4);
    expect(parsedGltf.vertices[1].x).toBeCloseTo(12, 4);

    const importedGltf = scene3dActions.importGltfText(embeddedGltf, "embedded.gltf");
    expect(importedGltf.kind).toBe("imported_gltf");
    expect(importedGltf.sourceFileName).toBe("embedded.gltf");
    expect(importedGltf.mesh.triangles).toHaveLength(4);
    expect(getScene3DState().lastError).toBeNull();
    expect(getScene3DState().statusMessage).toContain("glTF 読み込み完了");

    // 4. 外部 .bin を参照する .gltf では OBJ 構文エラーではなく日本語の案内メッセージを返す
    const externalBinGltf = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ uri: "external_mesh.bin", byteLength: 64 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 64 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    });
    expect(() => scene3dActions.importGltfText(externalBinGltf, "external.gltf")).toThrow(
      /Embedded \.gltf/,
    );
    expect(getScene3DState().lastError).toContain("external_mesh.bin");
    expect(getScene3DState().lastError).not.toContain("OBJ データを読み取れませんでした");
  });

  it("制作者が 3D 立体文字を追加し、文言と押し出し厚みをリアルタイム編集できる", () => {
    const textObj = scene3dActions.addText3D("仕立て屋 3D", { depth: 0.4, height: 1.0 });
    expect(textObj.kind).toBe("text3d");
    expect(textObj.mesh.triangles.length).toBeGreaterThan(24);

    const initialBounds = computeMeshBounds(textObj.mesh);
    expect(initialBounds.size.z).toBeCloseTo(0.4, 2);

    // 押し出し厚みを厚くすると Z 奥行きが確実に増加する
    scene3dActions.updateText3D(textObj.id, { text: "PRO", depth: 1.1 });
    const updated = getScene3DState().objects.find((o) => o.id === textObj.id);
    expect(updated?.textOptions?.text).toBe("PRO");
    expect(updated?.textOptions?.depth).toBeCloseTo(1.1, 2);

    const updatedBounds = computeMeshBounds(updated?.mesh ?? textObj.mesh);
    expect(updatedBounds.size.z).toBeCloseTo(1.1, 2);
  });

  it("制作者が 3D オブジェクトとカメラへキーフレームを打ち、中間時刻で滑らかに空間補間できる", () => {
    const cube = scene3dActions.addPrimitive("cube", "アニメ立方体");

    // 0ms の開始状態
    scene3dActions.setCurrentTimeMs(0);
    scene3dActions.updateObjectTransform(cube.id, {
      position: { x: -2, y: 0.5, z: 0 },
      rotationDeg: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    });
    scene3dActions.recordObjectKeyframe(cube.id, "linear", 0);

    scene3dActions.updateCamera({ yawDeg: -30, distance: 8, fovDeg: 40 });
    scene3dActions.recordCameraKeyframe("linear", 0);

    // 2000ms の終了状態
    scene3dActions.setCurrentTimeMs(2000);
    scene3dActions.updateObjectTransform(cube.id, {
      position: { x: 2, y: 2.5, z: -1 },
      rotationDeg: { x: 0, y: 180, z: 0 },
      scale: { x: 2, y: 2, z: 2 },
    });
    scene3dActions.recordObjectKeyframe(cube.id, "linear", 2000);

    scene3dActions.updateCamera({ yawDeg: 50, distance: 4, fovDeg: 60 });
    scene3dActions.recordCameraKeyframe("linear", 2000);

    // 中間 1000ms を評価
    const midFrame = evaluateScene3DAtTime(getScene3DState(), 1000);
    const midCube = midFrame.renderObjects.find((obj) => obj.id === cube.id);
    expect(midCube).toBeDefined();
    expect(midCube?.transform.position.x).toBeCloseTo(0, 2);
    expect(midCube?.transform.position.y).toBeCloseTo(1.5, 2);
    expect(midCube?.transform.position.z).toBeCloseTo(-0.5, 2);
    expect(midCube?.transform.rotationDeg.y).toBeCloseTo(90, 2);
    expect(midCube?.transform.scale.x).toBeCloseTo(1.5, 2);

    expect(midFrame.camera.yawDeg).toBeCloseTo(10, 2);
    expect(midFrame.camera.distance).toBeCloseTo(6, 2);
    expect(midFrame.camera.fovDeg).toBeCloseTo(50, 2);
  });

  it("制作者が平行光・環境光や粗さを変更すると、シェーディング輝度とレンダリング結果が物理的に変化する", () => {
    const surfaceNormal = { x: 0, y: 1, z: 0 };
    const worldPos = { x: 0, y: 0, z: 0 };
    const cameraPos = { x: 0, y: 3, z: 3 };

    const dimLit = shadeSurfacePoint({
      normal: surfaceNormal,
      worldPos,
      cameraPos,
      material: { ...DEFAULT_MATERIAL_3D, baseColorHex: "#7aa4e8", roughness: 0.7 },
      lighting: {
        ...DEFAULT_LIGHTING_RIG_3D,
        ambient: { colorHex: "#ffffff", intensity: 0.1 },
        directional: {
          enabled: true,
          direction: { x: 0, y: 1, z: 0.5 },
          colorHex: "#ffffff",
          intensity: 0.2,
        },
        point: { ...DEFAULT_LIGHTING_RIG_3D.point, enabled: false },
      },
    });

    const brightLit = shadeSurfacePoint({
      normal: surfaceNormal,
      worldPos,
      cameraPos,
      material: { ...DEFAULT_MATERIAL_3D, baseColorHex: "#7aa4e8", roughness: 0.2 },
      lighting: {
        ...DEFAULT_LIGHTING_RIG_3D,
        ambient: { colorHex: "#ffffff", intensity: 0.1 },
        directional: {
          enabled: true,
          direction: { x: 0, y: 1, z: 0.5 },
          colorHex: "#ffffff",
          intensity: 1.8,
        },
        point: { ...DEFAULT_LIGHTING_RIG_3D.point, enabled: false },
      },
    });

    expect(brightLit.luminance).toBeGreaterThan(dimLit.luminance + 0.35);

    // ストアの平行光強度を変化させてレンダープラン平均輝度が上がることも確認
    scene3dActions.updateDirectionalLight({ intensity: 0.15 });
    scene3dActions.updateAmbientLight({ intensity: 0.12 });
    const darkFrame = evaluateScene3DAtTime(getScene3DState());
    const darkPlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: darkFrame.camera,
      lighting: darkFrame.lighting,
      objects: darkFrame.renderObjects,
    });

    scene3dActions.updateDirectionalLight({ intensity: 2.4 });
    const lightFrame = evaluateScene3DAtTime(getScene3DState());
    const lightPlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: lightFrame.camera,
      lighting: lightFrame.lighting,
      objects: lightFrame.renderObjects,
    });

    expect(lightPlan.stats.drawnTriangles).toBeGreaterThan(0);
    expect(lightPlan.stats.averageLuminance).toBeGreaterThan(
      darkPlan.stats.averageLuminance + 0.12,
    );
  });

  it("制作者がオービット・パン・ズームでカメラを操作でき、バックフェースカリングと深度ソートが正しく機能する", () => {
    const startCam = DEFAULT_CAMERA_3D;
    const eyeBefore = computeCameraEye(startCam);

    // オービット操作（仰角は ±85° でクランプされジンバル反転を防ぐ）
    const orbited = orbitCamera(startCam, 45, 120);
    expect(orbited.pitchDeg).toBe(85);
    const eyeAfterOrbit = computeCameraEye(orbited);
    expect(eyeAfterOrbit.x).not.toBeCloseTo(eyeBefore.x, 2);

    // パン操作で注視点が移動する
    const panned = panCamera(startCam, 120, -60);
    expect(panned.target.x).not.toBeCloseTo(startCam.target.x, 3);

    // ズーム操作で距離が縮小・クランプされる
    const zoomedIn = zoomCamera(startCam, -0.5);
    expect(zoomedIn.distance).toBeLessThan(startCam.distance);
    const clampedZoom = zoomCamera(zoomedIn, -0.99);
    expect(clampedZoom.distance).toBeGreaterThanOrEqual(0.5);

    // 立方体 1 個（12三角形）はバックフェースカリングで裏側が間引かれ、残りの三角形は奥→手前に並ぶ
    const plan = buildScene3DRenderPlan({
      width: 800,
      height: 450,
      camera: startCam,
      lighting: DEFAULT_LIGHTING_RIG_3D,
      objects: [
        {
          id: "far-cube",
          name: "奥の立方体",
          visible: true,
          selected: false,
          mesh: createCubeMesh(1.2),
          transform: {
            position: { x: 0, y: 0.6, z: -2.2 },
            rotationDeg: { x: 0, y: 0, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
          },
          material: DEFAULT_MATERIAL_3D,
        },
        {
          id: "near-cube",
          name: "手前の立方体",
          visible: true,
          selected: true,
          mesh: createCubeMesh(1.2),
          transform: {
            position: { x: 0, y: 0.6, z: 1.2 },
            rotationDeg: { x: 0, y: 0, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
          },
          material: DEFAULT_MATERIAL_3D,
        },
      ],
    });

    expect(plan.stats.totalTriangles).toBe(24);
    expect(plan.stats.culledTriangles).toBeGreaterThan(0);
    expect(plan.stats.drawnTriangles).toBeLessThan(24);
    // Painter's algorithm: 先頭（奥）の深度 >= 末尾（手前）の深度
    for (let i = 1; i < plan.triangles.length; i += 1) {
      expect(plan.triangles[i - 1].depth).toBeGreaterThanOrEqual(plan.triangles[i].depth);
    }
    expect(plan.gizmoAxes).toHaveLength(3);
  });

  it("Scene3DStudioPanel が実画面マークアップを描画し、Canvas 2D へ透過合成プレビューを出力できる", () => {
    scene3dActions.addText3D("SHITATEYA", { depth: 0.4 });
    scene3dActions.recordCameraKeyframe("ease_in_out", 0);
    scene3dActions.setBackgroundMode("transparent");

    const html = renderToStaticMarkup(createElement(Scene3DStudioPanel));
    expect(html).toContain('data-scene3d-studio-panel="true"');
    expect(html).toContain('data-scene3d-canvas="true"');
    expect(html).toContain('data-scene3d-tree="true"');
    expect(html).toContain('data-scene3d-inspector="true"');
    expect(html).toContain('data-scene3d-timeline="true"');
    expect(html).toContain(".obj/.glb/.gltf/.stl 読込");
    expect(html).toContain('accept=".obj,.glb,.gltf,.stl"');
    expect(html).toContain("3D 立体文字");
    expect(html).toContain("3D 空間変形");
    expect(html).toContain("マテリアル・質感");

    // 実際の Canvas 2D コンテキスト呼び出し（透過モード：背景塗りつぶしなしで 3D のみ描画）
    const fillRect = vi.fn();
    const clearRect = vi.fn();
    const fill = vi.fn();
    const stroke = vi.fn();
    const mockCtx = {
      clearRect,
      fillRect,
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      fill,
      stroke,
      fillText: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineJoin: "round",
      font: "",
      textAlign: "center",
      textBaseline: "middle",
    } as unknown as CanvasRenderingContext2D;

    const frame = evaluateScene3DAtTime(getScene3DState());
    const rendered = renderScene3DToCanvas(mockCtx, {
      width: 640,
      height: 360,
      camera: frame.camera,
      lighting: frame.lighting,
      objects: frame.renderObjects,
      background: { mode: "transparent" },
      showGrid: true,
      showGizmo: true,
    });

    expect(clearRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(fillRect).not.toHaveBeenCalled(); // 完全透過背景のため矩形塗りつぶしを行わない
    expect(rendered.stats.drawnTriangles).toBeGreaterThan(20);
    expect(fill).toHaveBeenCalled();
    expect(stroke).toHaveBeenCalled();
  });
});
