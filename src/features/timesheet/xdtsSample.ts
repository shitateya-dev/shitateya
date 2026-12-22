import { XDTS_BLANK_VALUE, XDTS_HEADER_LINE } from "./xdtsEngine";

function cellEntry(frame: number, value: string): Record<string, unknown> {
  return { frame, data: [{ id: 0, values: [value] }] };
}

/** Sample hand-off sheet (48 frames, body / eye / mouth + one camera instruction column). */
export function buildSampleXdtsText(): string {
  const json = {
    header: { cut: "C001", scene: "S01" },
    timeTables: [
      {
        duration: 48,
        name: "C001",
        timeTableHeaders: [
          { fieldId: 0, names: ["体", "目", "口"] },
          { fieldId: 3, names: ["CAMERA"] },
        ],
        fields: [
          {
            fieldId: 0,
            tracks: [
              {
                trackNo: 0,
                frames: [
                  cellEntry(0, "1"),
                  cellEntry(12, "2"),
                  cellEntry(30, "3"),
                  cellEntry(42, XDTS_BLANK_VALUE),
                ],
              },
              {
                trackNo: 1,
                frames: [
                  cellEntry(0, "1"),
                  cellEntry(20, "2"),
                  cellEntry(24, "1"),
                  cellEntry(40, "2"),
                ],
              },
              {
                trackNo: 2,
                frames: [
                  cellEntry(0, "1"),
                  cellEntry(6, "2"),
                  cellEntry(10, "3"),
                  cellEntry(16, "2"),
                  cellEntry(22, "1"),
                  cellEntry(34, "3"),
                ],
              },
            ],
          },
          {
            fieldId: 3,
            tracks: [
              { trackNo: 0, frames: [cellEntry(8, "PAN_RIGHT"), cellEntry(36, XDTS_BLANK_VALUE)] },
            ],
          },
        ],
      },
    ],
    version: 5,
  };
  return `${XDTS_HEADER_LINE}\n${JSON.stringify(json)}`;
}
