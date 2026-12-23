import { Router } from "express";
import {
  readAnnotations,
  readDieRecord,
  withDieLock,
  writeAnnotations
} from "../store.js";
import type { CommentAnnotation } from "../types.js";
import type {
  AnnotationNet,
  AnnotationNetEdge,
  AnnotationNetNode,
  Cell,
  CellLayers,
  CellType,
  DieAnnotations,
  FloorplanRegion,
  GridDefinition,
  Guide,
  HumanAnnotation,
  IgnoreRect,
  IOPin,
  LayerShape,
  LayerType,
  ROIRectangle,
  RulerMeasurement,
  TraceBlockage,
  TraceRegion
} from "shared";

/**
 * Layers a shape may be written to. The analog / BiCMOS layers are in
 * the list too: the analog library generates cells that carry them.
 */
const VALID_LAYERS: LayerType[] = [
  "diffusion",
  "polysilicon",
  "metal1",
  "metal2",
  "metal3",
  "metal4",
  "metal5",
  "metal6",
  "contact",
  "via1", "via2", "via3", "via4", "via5",
  "wire_hitbox",
  // ── Analog / BiCMOS extension ────────
  "nwell",
  "pwell",
  "deep_nwell",
  "buried_layer",
  "base",
  "emitter",
  "collector_sinker",
  "jfet_gate",
  "jfet_channel",
  "resistor_body",
  "capacitor_bottom",
  "capacitor_top",
  "device_box",
  "hsr",
  "film",
  "npn_id",
  "pnp_id",
  "lpnp_id",
  "vpnp",
  "res_id",
  "cap_id",
  "diode_id",
  "collector",
  "bulk"
];

export interface AnnotationsRouterConfig {
  dataRoot: string;
  /** Called after each successful annotation write with the new revision.
   *  `originClientId` lets the broadcaster skip the tab that made the write. */
  onAnnotationsChanged?: (dieId: string, rev: number, originClientId?: string | null) => void;
}

function originClientId(request: import("express").Request): string | null {
  const raw = request.headers["x-client-id"];
  return typeof raw === "string" && raw.length > 0 && raw.length <= 128 ? raw : null;
}

type Notify = (dieId: string, rev: number, origin?: string | null) => void;

/**
 * Weak validator keyed on the annotations revision. Weak because the same JSON
 * representation can be served with different Content-Encoding values once
 * HTTP compression is enabled; the revision still identifies the document.
 */
export function annotationsEtag(rev: number | undefined): string {
  return `W/"rev-${rev ?? 0}"`;
}

/** Weak comparison per RFC 9110 for If-None-Match / ETag. */
export function ifNoneMatchMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const strip = (value: string) => value.trim().replace(/^W\//, "");
  const target = strip(etag);
  return header
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === "*" || strip(part) === target);
}

export function createAnnotationsRouter(config: AnnotationsRouterConfig) {
  const router = Router();
  const notify: Notify = (dieId, rev, origin = null) =>
    config.onAnnotationsChanged?.(dieId, rev, origin);

  // ─── Bulk ─────────────────────────────────────────────────────────

  router.get("/api/dies/:dieId/annotations", async (request, response, next) => {
    try {
      await readDieRecord(config.dataRoot, request.params.dieId);
      const annotations = await readAnnotations(config.dataRoot, request.params.dieId);
      const etag = annotationsEtag(annotations.rev);
      response.setHeader("Cache-Control", "no-cache");
      response.setHeader("ETag", etag);
      if (ifNoneMatchMatches(request.headers["if-none-match"], etag)) {
        response.status(304).end();
        return;
      }
      response.json(annotations);
    } catch (error) {
      next(error);
    }
  });

  router.put("/api/dies/:dieId/annotations", async (request, response, next) => {
    const { dieId } = request.params;
    try {
      await readDieRecord(config.dataRoot, dieId);
      const annotations = request.body as DieAnnotations;
      const rev = await withDieLock(dieId, () =>
        writeAnnotations(config.dataRoot, dieId, annotations)
      );
      notify(dieId, rev, originClientId(request));
      response.json({ ok: true, rev });
    } catch (error) {
      next(error);
    }
  });

  // ─── Per-collection (whole entity by id) ──────────────────────────

  registerCollectionRoutes<Cell>(router, config, notify, "cells", "cells");
  registerCollectionRoutes<CellType>(router, config, notify, "cell-types", "cellTypes");
  registerCollectionRoutes<AnnotationNet>(router, config, notify, "nets", "nets");
  registerCollectionRoutes<GridDefinition>(router, config, notify, "grids", "grids");
  registerOptionalCollectionRoutes<IOPin>(router, config, notify, "pins", "pins");
  registerOptionalCollectionRoutes<HumanAnnotation>(router, config, notify, "annotations", "annotations");
  registerOptionalCollectionRoutes<ROIRectangle>(router, config, notify, "rois", "rois");
  registerOptionalCollectionRoutes<IgnoreRect>(router, config, notify, "ignores", "ignores");
  registerOptionalCollectionRoutes<TraceRegion>(router, config, notify, "trace-regions", "traceRegions");
  registerOptionalCollectionRoutes<TraceBlockage>(router, config, notify, "trace-blockages", "traceBlockages");
  registerOptionalCollectionRoutes<Guide>(router, config, notify, "guides", "guides");
  registerOptionalCollectionRoutes<RulerMeasurement>(router, config, notify, "rulers", "rulers");
  registerOptionalCollectionRoutes<CommentAnnotation>(router, config, notify, "comments", "comments");
  registerOptionalCollectionRoutes<FloorplanRegion>(router, config, notify, "floorplan", "floorplanRegions");

  // ─── Net sub-entities ─────────────────────────────────────────────

  router.put(
    "/api/dies/:dieId/nets/:netId/nodes/:nodeId",
    async (request, response, next) => {
      const { dieId, netId, nodeId } = request.params;
      try {
        const node = request.body as AnnotationNetNode;
        if (node.id !== nodeId) {
          response.status(400).json({ error: "Body id must match URL id" });
          return;
        }
        const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
          const net = annotations.nets.find((n) => n.id === netId);
          if (!net) return { status: 404, error: "Net not found" };
          net.nodes = upsertById(net.nodes, node);
          return null;
        });
        sendMutationResult(request, response, dieId, result, notify);
      } catch (error) {
        next(error);
      }
    }
  );

  router.delete(
    "/api/dies/:dieId/nets/:netId/nodes/:nodeId",
    async (request, response, next) => {
      const { dieId, netId, nodeId } = request.params;
      try {
        const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
          const net = annotations.nets.find((n) => n.id === netId);
          if (!net) return { status: 404, error: "Net not found" };
          net.nodes = removeById(net.nodes, nodeId);
          // Cascade: drop any edges that referenced this node
          net.edges = net.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
          return null;
        });
        sendMutationResult(request, response, dieId, result, notify);
      } catch (error) {
        next(error);
      }
    }
  );

  router.put(
    "/api/dies/:dieId/nets/:netId/edges/:edgeId",
    async (request, response, next) => {
      const { dieId, netId, edgeId } = request.params;
      try {
        const edge = request.body as AnnotationNetEdge;
        if (edge.id !== edgeId) {
          response.status(400).json({ error: "Body id must match URL id" });
          return;
        }
        const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
          const net = annotations.nets.find((n) => n.id === netId);
          if (!net) return { status: 404, error: "Net not found" };
          // Both endpoints must reference existing nodes
          const nodeIds = new Set(net.nodes.map((n) => n.id));
          if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
            return { status: 400, error: "Edge endpoints must reference existing nodes" };
          }
          net.edges = upsertById(net.edges, edge);
          return null;
        });
        sendMutationResult(request, response, dieId, result, notify);
      } catch (error) {
        next(error);
      }
    }
  );

  router.delete(
    "/api/dies/:dieId/nets/:netId/edges/:edgeId",
    async (request, response, next) => {
      const { dieId, netId, edgeId } = request.params;
      try {
        const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
          const net = annotations.nets.find((n) => n.id === netId);
          if (!net) return { status: 404, error: "Net not found" };
          net.edges = removeById(net.edges, edgeId);
          return null;
        });
        sendMutationResult(request, response, dieId, result, notify);
      } catch (error) {
        next(error);
      }
    }
  );

  // ─── Cell type layer shapes ───────────────────────────────────────

  router.put(
    "/api/dies/:dieId/cell-types/:ctId/layers/:layer/shapes/:shapeId",
    async (request, response, next) => {
      const { dieId, ctId, layer, shapeId } = request.params;
      if (!isValidLayer(layer)) {
        response.status(400).json({ error: "Unknown layer" });
        return;
      }
      try {
        const shape = request.body as LayerShape;
        if (shape.id !== shapeId) {
          response.status(400).json({ error: "Body id must match URL id" });
          return;
        }
        const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
          const cellType = annotations.cellTypes.find((ct) => ct.id === ctId);
          if (!cellType) return { status: 404, error: "Cell type not found" };
          const layers: CellLayers = cellType.layers ?? {};
          const shapes = layers[layer] ?? [];
          layers[layer] = upsertById(shapes, shape);
          cellType.layers = layers;
          return null;
        });
        sendMutationResult(request, response, dieId, result, notify);
      } catch (error) {
        next(error);
      }
    }
  );

  // ─── Ruler measurements ───────────────────────────────────────

  router.put("/api/dies/:dieId/rulers/:id", async (request, response, next) => {
    const { dieId, id } = request.params;
    try {
      const item = request.body as RulerMeasurement;
      const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
        const rulers = annotations.rulers ?? [];
        annotations.rulers = upsertById(rulers, item);
        return null;
      });
      sendMutationResult(request, response, dieId, result, notify);
    } catch (error) {
      next(error);
    }
  });

  router.delete("/api/dies/:dieId/rulers/:id", async (request, response, next) => {
    const { dieId, id } = request.params;
    try {
      const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
        const rulers = annotations.rulers ?? [];
        annotations.rulers = removeById(rulers, id);
        return null;
      });
      sendMutationResult(request, response, dieId, result, notify);
    } catch (error) {
      next(error);
    }
  });

  // ─── Config (umPerPx, process) ─────────────────────────────────────────-

  router.put("/api/dies/:dieId/config", async (request, response, next) => {
    const { dieId } = request.params;
    try {
      const body = request.body as { umPerPx?: number; process?: DieAnnotations["process"] | null };
      const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
        if (body.umPerPx !== undefined) annotations.umPerPx = body.umPerPx;
        if (body.process === null) delete annotations.process;
        else if (body.process !== undefined) annotations.process = body.process;
        return null;
      });
      sendMutationResult(request, response, dieId, result, notify);
    } catch (error) {
      next(error);
    }
  });

  // ─── Cell-type layer shapes ────────────────────────────────────

  router.delete(
    "/api/dies/:dieId/cell-types/:ctId/layers/:layer/shapes/:shapeId",
    async (request, response, next) => {
      const { dieId, ctId, layer, shapeId } = request.params;
      if (!isValidLayer(layer)) {
        response.status(400).json({ error: "Unknown layer" });
        return;
      }
      try {
        const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
          const cellType = annotations.cellTypes.find((ct) => ct.id === ctId);
          if (!cellType || !cellType.layers) return null;
          const shapes = cellType.layers[layer];
          if (!shapes) return null;
          cellType.layers[layer] = removeById(shapes, shapeId);
          return null;
        });
        sendMutationResult(request, response, dieId, result, notify);
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}

// ─── Helpers ─────────────────────────────────────────────────────────

interface MutationError {
  status: number;
  error: string;
}

type MutationResult = MutationError | { rev: number };

async function mutateAnnotations(
  dataRoot: string,
  dieId: string,
  mutate: (annotations: DieAnnotations) => MutationError | null
): Promise<MutationResult> {
  await readDieRecord(dataRoot, dieId);
  return withDieLock(dieId, async (): Promise<MutationResult> => {
    const annotations = await readAnnotations(dataRoot, dieId);
    const result = mutate(annotations);
    if (result) return result;
    const rev = await writeAnnotations(dataRoot, dieId, annotations);
    return { rev };
  });
}

function isError(result: MutationResult): result is MutationError {
  return "error" in result;
}

function sendMutationResult(
  request: import("express").Request,
  response: import("express").Response,
  dieId: string,
  result: MutationResult,
  notify: Notify
): void {
  if (isError(result)) {
    response.status(result.status).json({ error: result.error });
    return;
  }
  notify(dieId, result.rev, originClientId(request));
  response.json({ ok: true, rev: result.rev });
}

function upsertById<T extends { id: string }>(collection: T[], item: T): T[] {
  const index = collection.findIndex((existing) => existing.id === item.id);
  if (index === -1) return [...collection, item];
  return collection.map((existing, i) => (i === index ? item : existing));
}

function removeById<T extends { id: string }>(collection: T[], id: string): T[] {
  return collection.filter((existing) => existing.id !== id);
}

function isValidLayer(layer: string): layer is LayerType {
  return (VALID_LAYERS as string[]).includes(layer);
}

function registerCollectionRoutes<T extends { id: string }>(
  router: Router,
  config: { dataRoot: string },
  notify: Notify,
  pathName: string,
  field: "cells" | "cellTypes" | "nets" | "grids"
) {
  router.put(`/api/dies/:dieId/${pathName}/:id`, async (request, response, next) => {
    const { dieId, id } = request.params;
    try {
      const item = request.body as T;
      if (item.id !== id) {
        response.status(400).json({ error: "Body id must match URL id" });
        return;
      }
      const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
        const collection = annotations[field] as unknown as T[];
        (annotations as unknown as Record<string, T[]>)[field] = upsertById(collection, item);
        return null;
      });
      sendMutationResult(request, response, dieId, result, notify);
    } catch (error) {
      next(error);
    }
  });

  router.delete(`/api/dies/:dieId/${pathName}/:id`, async (request, response, next) => {
    const { dieId, id } = request.params;
    try {
      const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
        const collection = annotations[field] as unknown as T[];
        (annotations as unknown as Record<string, T[]>)[field] = removeById(collection, id);
        return null;
      });
      sendMutationResult(request, response, dieId, result, notify);
    } catch (error) {
      next(error);
    }
  });
}

function registerOptionalCollectionRoutes<T extends { id: string }>(
  router: Router,
  config: { dataRoot: string },
  notify: Notify,
  pathName: string,
  field: "pins" | "annotations" | "rois" | "ignores" | "traceRegions" | "traceBlockages" | "guides" | "rulers" | "comments" | "floorplanRegions"
) {
  router.put(`/api/dies/:dieId/${pathName}/:id`, async (request, response, next) => {
    const { dieId, id } = request.params;
    try {
      const item = request.body as T;
      if (item.id !== id) {
        response.status(400).json({ error: "Body id must match URL id" });
        return;
      }
      const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
        const collection = (annotations[field] ?? []) as unknown as T[];
        (annotations as unknown as Record<string, T[]>)[field] = upsertById(collection, item);
        return null;
      });
      sendMutationResult(request, response, dieId, result, notify);
    } catch (error) {
      next(error);
    }
  });

  router.delete(`/api/dies/:dieId/${pathName}/:id`, async (request, response, next) => {
    const { dieId, id } = request.params;
    try {
      const result = await mutateAnnotations(config.dataRoot, dieId, (annotations) => {
        const collection = (annotations[field] ?? []) as unknown as T[];
        (annotations as unknown as Record<string, T[]>)[field] = removeById(collection, id);
        return null;
      });
      sendMutationResult(request, response, dieId, result, notify);
    } catch (error) {
      next(error);
    }
  });
}
