import { describe, expect, it } from "vitest";
import { ANNOTATION_MIN, annotationBox, annotationLabel, createAnnotation, moveAnnotation, removeAnnotation, updateAnnotation } from "../../src/features/workspace/model/annotations";
import { AnnotationSchema, type Annotation } from "../../src/features/workspace/model/arrangement-schema";
import { containedIds, memberPositions, startGroupDrag, type Item } from "../../src/features/workspace/model/groups";

const group: Item = { id: "g", x: 0, y: 0, w: 500, h: 400 };
const block = (id: string, x: number, y: number, w = 240, h = 120): Item => ({ id, x, y, w, h });

describe("group membership (T142, FR-038)", () => {
  it("is computed from the boxes fully inside the group at drag start; a box that only overlaps is not a member", () => {
    const items = [block("a", 20, 20), block("b", 250, 250), block("c", 400, 300), block("outside", 700, 20)];
    expect(containedIds(group, items)).toEqual(["a", "b"]); // c sticks out to the right and bottom
  });

  it("moving the group moves exactly the members that were inside when the drag started", () => {
    const items = [block("a", 20, 20), block("b", 250, 250), block("out", 700, 20)];
    const drag = startGroupDrag(group, items);
    const moved = memberPositions(drag, { x: 100, y: 50 });
    expect([...moved.keys()].sort()).toEqual(["a", "b"]);
    expect(moved.get("a")).toEqual({ x: 120, y: 70 });
    expect(moved.get("b")).toEqual({ x: 350, y: 300 });
  });

  it("moving a block out removes it: the next drag does not include it (membership is never stored)", () => {
    const inside = [block("a", 20, 20), block("b", 250, 250)];
    expect(containedIds(group, inside)).toContain("b");
    const afterMove = [block("a", 20, 20), block("b", 900, 900)];
    expect(containedIds(group, afterMove)).toEqual(["a"]);
  });

  it("deleting a group leaves its blocks and the other annotations untouched", () => {
    const g = createAnnotation("group", { x: 0, y: 0 }, [], "11111111-1111-4111-8111-111111111111");
    const n = createAnnotation("note", { x: 10, y: 10 }, g ? [g] : [], "22222222-2222-4222-8222-222222222222");
    if (!g || !n) throw new Error("not created");
    const blocks = { "agent:00000000-0000-4000-8000-000000000001": { x: 5, y: 5 } };
    const before = JSON.stringify(blocks);
    const rest = removeAnnotation([g, n], g.id);
    expect(rest).toEqual([n]);
    expect(JSON.stringify(blocks)).toBe(before);
  });

  it("annotations inside a group are members too, and an arrow counts by the box spanning both ends", () => {
    const arrow: Annotation = { id: "ar", kind: "arrow", x: 50, y: 50, x2: 200, y2: 120, z: 1, color: "ink", head: "end" };
    const box = annotationBox(arrow);
    expect(containedIds(group, [{ id: arrow.id, ...box }])).toEqual(["ar"]);
    expect(moveAnnotation(arrow, 10, -5)).toMatchObject({ x: 60, y: 45, x2: 210, y2: 115 });
  });
});

describe("annotation model", () => {
  const schemaOk = (a: Annotation | null): boolean => a !== null && AnnotationSchema.safeParse(a).success;
  it("every kind is created valid against the stored schema, with its minimum size respected", () => {
    for (const kind of ["note", "text", "arrow", "rect", "group"] as const) expect(schemaOk(createAnnotation(kind, { x: 10.4, y: 20.6 }, [])), kind).toBe(true);
    const note = createAnnotation("note", { x: 0, y: 0 }, []);
    expect(note && note.kind === "note" && note.w >= ANNOTATION_MIN.note.w && note.h >= ANNOTATION_MIN.note.h).toBe(true);
  });
  it("new annotations go on top; a group always sits below the others", () => {
    const first = createAnnotation("note", { x: 0, y: 0 }, [], "33333333-3333-4333-8333-333333333333");
    const second = createAnnotation("rect", { x: 0, y: 0 }, first ? [first] : []);
    const g = createAnnotation("group", { x: 0, y: 0 }, first && second ? [first, second] : []);
    expect((second?.z ?? 0) > (first?.z ?? 0)).toBe(true);
    expect(g?.z).toBe(0);
  });
  it("the accessible name carries the person's own text", () => {
    const note = createAnnotation("note", { x: 0, y: 0 }, []);
    if (note?.kind !== "note") throw new Error("note");
    expect(annotationLabel(updateAnnotation([note], note.id, { text: "  call   the\nvendor " })[0] as Annotation)).toBe("Note: call the vendor");
    expect(annotationLabel(note)).toBe("Note (empty)");
  });
  it("there is no freehand kind (FR-041)", () => {
    expect(["note", "text", "arrow", "rect", "group"]).not.toContain("freehand");
    expect(AnnotationSchema.safeParse({ id: "44444444-4444-4444-8444-444444444444", kind: "freehand", x: 0, y: 0, z: 0, color: "ink" }).success).toBe(false);
  });
  it("the cap of 500 annotations is respected", () => {
    const many = Array.from({ length: 500 }, (_, i) => createAnnotation("rect", { x: i, y: 0 }, []) as Annotation);
    expect(createAnnotation("note", { x: 0, y: 0 }, many)).toBeNull();
  });
});
