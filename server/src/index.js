import "dotenv/config";
import express from "express";
import cors from "cors";
import crypto from "node:crypto";
import { processContent, detectContentType } from "./contentTypes/index.js";
import {
  saveTraining,
  loadTraining,
  updateTrainingProgress,
} from "./utils/storage.js";
import { EXTENSION_FALLBACK_HINT } from "./utils/sourceErrors.js";

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json({ limit: "1mb" }));

const buildResponsePayload = (record, request) => {
  const segments = Array.isArray(record.payload?.segments)
    ? record.payload.segments
    : [];
  const progress = record.progress || {};

  const normalizedCompleted = segments.map((_, index) =>
    Boolean(progress.completed?.[index]),
  );
  const maxIndex = Math.max(segments.length - 1, 0);
  const rawActiveIndex = Number.isInteger(progress.activeIndex)
    ? progress.activeIndex
    : 0;
  const normalizedActiveIndex = Math.min(
    Math.max(rawActiveIndex, 0),
    maxIndex,
  );

  const shareApiUrl = `${request.protocol}://${request.get("host")}/api/training/${record.id}?source=${encodeURIComponent(record.sourceUrl)}`;

  return {
    ...record.payload,
    shareId: record.id,
    shareApiUrl,
    progress: {
      completed: normalizedCompleted,
      activeIndex: normalizedActiveIndex,
    },
  };
};

app.get("/health", (request, response) => {
  response.json({ status: "ok" });
});

app.post("/api/process", async (request, response) => {
  const { url } = request.body || {};

  if (!url) {
    response.status(400).json({ error: "A url field is required." });
    return;
  }

  try {
    const trimmedUrl = String(url).trim();
    const detectedType = detectContentType(trimmedUrl);
    const contentType = detectedType?.type || "unknown";
    
    console.log("[api/process] Processing request:", {
      url: trimmedUrl,
      contentType,
    });

    const payload = await processContent(trimmedUrl);

    const progress = {
      completed: payload.segments.map(() => false),
      activeIndex: 0,
    };

    const shareId = crypto.randomUUID();
    const record = {
      id: shareId,
      sourceUrl: trimmedUrl,
      payload,
      progress,
    };

    await saveTraining(record.id, record.sourceUrl, record.payload, record.progress);

    console.log("[api/process] Processing succeeded:", {
      contentType,
      shareId,
      segmentCount: payload.segments.length,
    });

    response.json(buildResponsePayload(record, request));

  } catch (error) {
    console.error("[api/process] Processing failed:", {
      url: request.body?.url,
      errorMessage: error.message,
      errorName: error.name,
      errorStack: error.stack,
    });
    // Errors that carry a userMessage explain a failure the reader can act
    // on, such as a site that blocks automated readers
    if (error.userMessage) {
      response.status(error.statusCode || 422).json({
        error: error.userMessage,
        reason: error.reason,
      });
      return;
    }
    // Any other article failure: the page may still open in a browser, which
    // is where the extension reads it. Videos and Drive folders have no such
    // route, so they keep the plain message.
    const isArticle = detectContentType(String(request.body?.url).trim())?.type === "article";
    response.status(500).json({
      error: isArticle
        ? `Unable to process the provided URL. ${EXTENSION_FALLBACK_HINT}`
        : "Unable to process the provided URL.",
      details: error.message,
    });
  }
});

app.get("/api/training/:id", async (request, response) => {
  const { id } = request.params;
  const source = String(request.query.source || "").trim();

  if (!source) {
    response.status(400).json({ error: "A source query parameter is required." });
    return;
  }

  try {
    const record = await loadTraining(id);

    if (!record) {
      response.status(404).json({ error: "Training not found." });
      return;
    }

    if (record.sourceUrl !== source) {
      response.status(403).json({ error: "Source URL mismatch." });
      return;
    }

    response.json(buildResponsePayload(record, request));
  } catch (error) {
    console.error("Unable to load training", error.message);
    response.status(500).json({ error: "Unable to load training." });
  }
});

app.patch("/api/training/:id/progress", async (request, response) => {
  const { id } = request.params;
  const source = String(request.query.source || "").trim();
  const { completed, activeIndex } = request.body || {};

  if (!source) {
    response.status(400).json({ error: "A source query parameter is required." });
    return;
  }

  try {
    const updated = await updateTrainingProgress(id, source, {
      completed,
      activeIndex,
    });

    if (!updated) {
      response.status(404).json({ error: "Training not found." });
      return;
    }

    response.json(buildResponsePayload(updated, request));
  } catch (error) {
    if (error.code === "SOURCE_MISMATCH") {
      response.status(403).json({ error: "Source URL mismatch." });
      return;
    }

    console.error("Unable to update training", error.message);
    response.status(500).json({ error: "Unable to update training." });
  }
});

app.use((_, response) => {
  response.status(404).json({ error: "Not found" });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

export default app;
