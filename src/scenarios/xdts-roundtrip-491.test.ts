import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { XdtsTimesheetStudioModal } from "../features/timesheet/XdtsTimesheetStudioModal";
import {
  applyXdtsEdit,
  applyXdtsEdits,
  buildXdtsJson,
  diffXdts,
  findMissingDrawings,
  parseDrawingNumberSpec,
  parseXdts,
  resolveTrackCells,
  serializeXdts,
  verifyXdtsRoundTrip,
  XDTS_HEADER_LINE,
  type XdtsDocument,
} from "../features/timesheet/xdtsEngine";
import { buildSampleXdtsText } from "../features/timesheet/xdtsSample";
import {
  loadXdtsSession,
  saveXdtsSession,
  XDTS_SESSION_STORAGE_KEY,
  type XdtsSessionStorageLike,
} from "../features/timesheet/xdtsSession";

function mustParse(text: string): XdtsDocument {
  const res = parseXdts(text);
  if (!res.ok) throw new Error(res.error);
  return res.doc;
}

function memoryStorage(): XdtsSessionStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function track(doc: XdtsDocument, label: string) {
  const found = doc.tables[0].cellTracks.find((t) => t.label === label);
  if (!found) throw new Error(`track ${label} missing`);
  return found;
}

describe("Issue #491: 外部タイムシート（XDTS）の読込・見比べ・切替位置編集・書き戻し", () => {
  it("見出し行つき・JSON のみの両形式を読み込み、体・目・口の絵番号・開始・長さ・空白を見比べられ、不正な入力は原因つきで拒否する", () => {
    const sample = buildSampleXdtsText();
    const withHeader = mustParse(sample);
    expect(withHeader.hasHeaderLine).toBe(true);
    const bodyText = sample.slice(sample.indexOf("\n") + 1);
    // JSON のみ・BOM・CRLF でも同じ結果
    const plain = mustParse(`\uFEFF${bodyText.replace(/,/g, ",\r\n")}`);
    expect(plain.hasHeaderLine).toBe(false);

    for (const doc of [withHeader, plain]) {
      const table = doc.tables[0];
      expect(table.duration).toBe(48);
      expect(table.cellTracks.map((t) => t.label)).toEqual(["体", "目", "口"]);
      expect(table.cellTracks.map((t) => t.role)).toEqual(["body", "eye", "mouth"]);
      const body = track(doc, "体");
      expect(body.segments.map((s) => [s.startFrame, s.length, s.cell])).toEqual([
        [0, 12, "1"],
        [12, 18, "2"],
        [30, 12, "3"],
        [42, 6, null], // 空白（空セル）
      ]);
      const cells = resolveTrackCells(body, 48);
      expect(cells[11]).toBe("1");
      expect(cells[12]).toBe("2");
      expect(cells[45]).toBeNull();
    }

    // 未対応の指示（カメラワーク列）は件数つきで明示される
    expect(withHeader.unsupported).toHaveLength(1);
    expect(withHeader.unsupported[0].label).toBe("CAMERA");
    expect(withHeader.unsupported[0].count).toBe(1);
    expect(withHeader.unsupported[0].detailJa).toContain("取り込めません");

    // 負の検証: 不正入力は日本語の理由つきで拒否
    expect(parseXdts("").ok).toBe(false);
    expect(parseXdts("これは JSON ではありません").ok).toBe(false);
    expect(parseXdts('{"timeTables":[]}').ok).toBe(false);
    expect(parseXdts('{"timeTables":[{"duration":0,"fields":[]}]}').ok).toBe(false);
    const outOfRange = parseXdts(
      JSON.stringify({
        timeTables: [
          {
            duration: 10,
            timeTableHeaders: [{ fieldId: 0, names: ["体"] }],
            fields: [
              {
                fieldId: 0,
                tracks: [{ trackNo: 0, frames: [{ frame: 12, data: [{ id: 0, values: ["1"] }] }] }],
              },
            ],
          },
        ],
      }),
    );
    expect(outOfRange.ok).toBe(false);
    if (!outOfRange.ok) expect(outOfRange.error).toContain("範囲外");
    const dup = parseXdts(
      JSON.stringify({
        timeTables: [
          {
            duration: 10,
            timeTableHeaders: [{ fieldId: 0, names: ["体"] }],
            fields: [
              {
                fieldId: 0,
                tracks: [
                  {
                    trackNo: 0,
                    frames: [
                      { frame: 2, data: [{ id: 0, values: ["1"] }] },
                      { frame: 2, data: [{ id: 0, values: ["2"] }] },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error).toContain("重複");
  });

  it("一つの切替位置を直して書き戻すと、変更箇所以外と総コマ数が原本と完全に一致し、原本は不変で、不一致は必ず検出される", () => {
    const rawText = buildSampleXdtsText();
    const rawBefore = String(rawText);
    const original = mustParse(rawText);

    // 口の 2 つ目の切替（コマ 7 の絵 2）を 2 コマ後ろへ（0 始まり 6 → 8）
    const mouthIdx = track(original, "口").segments.findIndex((s) => s.startFrame === 6);
    const edit = { tableIndex: 0, trackNo: 2, segmentIndex: mouthIdx, newStartFrame: 8 };
    const res = applyXdtsEdit(original, edit);
    expect(res.ok && res.changed).toBe(true);
    if (!res.ok) return;
    const edited = res.doc;

    // 原本の文書・文字列は不変
    expect(track(original, "口").segments[mouthIdx].startFrame).toBe(6);
    expect(rawText).toBe(rawBefore);

    // 書き戻し → 読み直し
    const written = serializeXdts(edited);
    expect(written.startsWith(XDTS_HEADER_LINE)).toBe(true);
    const reread = mustParse(written);
    expect(reread.tables[0].duration).toBe(48);
    for (const label of ["体", "目"]) {
      expect(resolveTrackCells(track(reread, label), 48)).toEqual(
        resolveTrackCells(track(original, label), 48),
      );
    }
    const mouthBefore = resolveTrackCells(track(original, "口"), 48);
    const mouthAfter = resolveTrackCells(track(reread, "口"), 48);
    const changedFrames = mouthBefore.flatMap((c, f) => (c !== mouthAfter[f] ? [f] : []));
    expect(changedFrames).toEqual([6, 7]); // 変更箇所のみ
    expect(mouthAfter[6]).toBe("1");
    expect(mouthAfter[8]).toBe("2");
    // 未対応の指示列もそのまま残る
    expect(reread.unsupported).toHaveLength(1);
    expect(verifyXdtsRoundTrip(edited).ok).toBe(true);

    // 差分報告
    const diff = diffXdts(original, edited);
    expect(diff.totalFramesMatch).toBe(true);
    expect(diff.outsideEditsIdentical).toBe(true);
    expect(diff.editedTrackLabels).toEqual(["口"]);
    expect(diff.changedRanges).toEqual([
      { tableIndex: 0, trackLabel: "口", fromFrame: 6, toFrame: 7, before: "2", after: "1" },
    ]);

    // 検出力: 変更箇所以外（カメラ列）を書き換えると必ず不一致になる
    const tamperedJson = buildXdtsJson(edited);
    const timeTables = tamperedJson.timeTables as {
      fields: { fieldId: number; tracks: { frames: { frame: number }[] }[] }[];
    }[];
    const cameraField = timeTables[0].fields.find((f) => f.fieldId === 3);
    if (cameraField) cameraField.tracks[0].frames[0].frame = 9;
    const tampered: XdtsDocument = { ...edited, json: tamperedJson };
    expect(diffXdts(original, tampered).outsideEditsIdentical).toBe(false);
    // 体の列（未編集）を書き換えた場合も検出される
    const tamperedBodyJson = buildXdtsJson(edited);
    const bodyField = (
      tamperedBodyJson.timeTables as {
        fields: { fieldId: number; tracks: { frames: { frame: number }[] }[] }[];
      }[]
    )[0].fields.find((f) => f.fieldId === 0);
    if (bodyField) bodyField.tracks[0].frames[1].frame = 13;
    expect(diffXdts(original, { ...edited, json: tamperedBodyJson }).outsideEditsIdentical).toBe(
      false,
    );

    // 編集後の再編集も積み重なり、取り消し（原本へ戻す）でも原本は無傷
    const again = applyXdtsEdits(original, [edit, { ...edit, newStartFrame: 9 }]);
    expect(again.applied).toHaveLength(2);
    expect(diffXdts(original, original).changedRanges).toHaveLength(0);
  });

  it("切替位置の編集は、先頭・長さ0以下・範囲外・同位置を安全に扱い、原本を変えない", () => {
    const original = mustParse(buildSampleXdtsText());
    const body = track(original, "体");
    const base = { tableIndex: 0, trackNo: 0 };

    // 先頭の絵は動かせない
    expect(applyXdtsEdit(original, { ...base, segmentIndex: 0, newStartFrame: 3 }).ok).toBe(false);
    // 前の絵が 0 コマ以下になる（先頭の開始 0 以下）
    const toZero = applyXdtsEdit(original, { ...base, segmentIndex: 1, newStartFrame: 0 });
    expect(toZero.ok).toBe(false);
    // 次の絵が 0 コマ以下になる（次の切替以降へ）
    expect(applyXdtsEdit(original, { ...base, segmentIndex: 1, newStartFrame: 30 }).ok).toBe(false);
    // 総コマ数の外
    const outside = applyXdtsEdit(original, { ...base, segmentIndex: 1, newStartFrame: 99 });
    expect(outside.ok).toBe(false);
    if (!outside.ok) expect(outside.error).toContain("範囲");
    expect(
      applyXdtsEdit(original, { ...base, segmentIndex: 1, newStartFrame: Number.NaN }).ok,
    ).toBe(false);
    // 同じ位置は変更なし
    const same = applyXdtsEdit(original, { ...base, segmentIndex: 1, newStartFrame: 12 });
    expect(same.ok && !same.changed).toBe(true);
    // 存在しない列
    expect(
      applyXdtsEdit(original, { ...base, trackNo: 9, segmentIndex: 1, newStartFrame: 5 }).ok,
    ).toBe(false);

    // 拒否・無変更のいずれでも原本の切替は変わらない
    expect(body.segments.map((s) => s.startFrame)).toEqual([0, 12, 30, 42]);
    expect(body.edited).toBe(false);
  });

  it("絵の不足は用意済みの絵を入力した列だけで検出し、未入力は未確認・空白は対象外・不正な範囲指定は案内する", () => {
    const doc = mustParse(buildSampleXdtsText());

    // 未入力の列は不足なしと誤判定しない（検出 0 件だが「未確認」扱い）
    expect(findMissingDrawings(doc, 0, {})).toEqual([]);

    const mouthSpec = parseDrawingNumberSpec("1-2");
    const bodySpec = parseDrawingNumberSpec("1, 2, 3");
    const missing = findMissingDrawings(doc, 0, { 口: mouthSpec.numbers, 体: bodySpec.numbers });
    // 口の絵 3 が不足（コマ 11 と 35 の 2 か所）。体は空白（空セル）があっても不足にならない
    expect(missing.map((m) => [m.trackLabel, m.cell, m.startFrame])).toEqual([
      ["口", "3", 10],
      ["口", "3", 34],
    ]);
    expect(findMissingDrawings(doc, 0, { 口: parseDrawingNumberSpec("1-3").numbers })).toEqual([]);

    // 不正な範囲指定は例外にならず無効扱い
    const bad = parseDrawingNumberSpec("5-2, 1-999999, 3a, ###, 7");
    expect(bad.invalidTokens).toEqual(["5-2", "1-999999", "###"]);
    expect(bad.numbers.has("7")).toBe(true);
    expect(bad.numbers.has("3a")).toBe(true);
  });

  it("再読込で原本・編集・用意済みの絵が復元され、壊れた保存内容は初期状態へ安全に戻り、画面に新機能と内部記号の非露出が描画される", () => {
    const rawText = buildSampleXdtsText();
    const storage = memoryStorage();
    const original = mustParse(rawText);
    saveXdtsSession(
      {
        rawText,
        edits: [{ tableIndex: 0, trackNo: 2, segmentIndex: 2, newStartFrame: 8 }],
        availableByLabel: { 口: "1-2" },
      },
      storage,
    );
    const restored = loadXdtsSession(storage);
    expect(restored).not.toBeNull();
    expect(restored?.rawText).toBe(rawText);
    expect(restored?.edits).toHaveLength(1);
    expect(restored?.availableByLabel.口).toBe("1-2");
    expect(track(restored?.current ?? original, "口").segments[2].startFrame).toBe(8);
    expect(track(restored?.original ?? original, "口").segments[2].startFrame).toBe(10);

    // 負の検証: 壊れた保存内容・読めない原本は null（初期状態）
    storage.setItem(XDTS_SESSION_STORAGE_KEY, "{broken");
    expect(loadXdtsSession(storage)).toBeNull();
    storage.setItem(XDTS_SESSION_STORAGE_KEY, JSON.stringify({ rawText: "not xdts", edits: [] }));
    expect(loadXdtsSession(storage)).toBeNull();

    // 画面: 読込前の入口
    const emptyHtml = renderToStaticMarkup(
      createElement(XdtsTimesheetStudioModal, {
        open: true,
        onClose: () => undefined,
        storage: memoryStorage(),
      }),
    );
    expect(emptyHtml).toContain('data-testid="xdts-load-textarea"');
    expect(emptyHtml).toContain('data-testid="xdts-sample-btn"');

    // 画面: 読込後の表・編集・不足確認・未対応指示・書き戻し
    const html = renderToStaticMarkup(
      createElement(XdtsTimesheetStudioModal, {
        open: true,
        onClose: () => undefined,
        storage: memoryStorage(),
        initialText: rawText,
      }),
    );
    expect(html).toContain('data-testid="xdts-grid"');
    expect(html).toContain("総コマ数 48");
    expect(html).toContain("原本は読み込んだまま保持中");
    for (const label of ["体", "目", "口"]) expect(html).toContain(`>${label}<`);
    expect(html).toContain('data-testid="xdts-unsupported-list"');
    expect(html).toContain("カメラワーク");
    expect(html).toContain('data-testid="xdts-export-btn"');
    expect(html).toContain("XDTS として書き戻し");
    expect(html).toContain("用意済みの絵");
    // 内部記号（SYMBOL_NULL_CELL / fieldId）や色直書きが画面に出ない
    expect(html).not.toContain("SYMBOL_NULL_CELL");
    expect(html).not.toContain("fieldId");
    expect(html).not.toMatch(/bg-\[#|text-\[#|text-white/);
  });
});
