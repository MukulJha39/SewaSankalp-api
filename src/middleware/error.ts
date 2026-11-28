import type { ErrorRequestHandler, RequestHandler } from "express";
import mongoose from "mongoose";
import { HttpError } from "../utils/errors";
import { isProd } from "../config/env";

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({ error: { code: "NOT_FOUND", message: `No route for ${req.method} ${req.path}` } });
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  // Malformed JSON / oversized body from express.json()
  if (err?.type === "entity.parse.failed") {
    res.status(400).json({ error: { code: "BAD_JSON", message: "Request body is not valid JSON" } });
    return;
  }
  if (err?.type === "entity.too.large") {
    res.status(413).json({ error: { code: "PAYLOAD_TOO_LARGE", message: "Request body too large" } });
    return;
  }
  if (err instanceof mongoose.Error.ValidationError) {
    res.status(400).json({ error: { code: "BAD_REQUEST", message: err.message } });
    return;
  }
  if (err?.code === 11000) {
    res.status(409).json({ error: { code: "CONFLICT", message: "Duplicate value", details: err.keyValue } });
    return;
  }

  req.log?.error({ err }, "Unhandled error");
  res.status(500).json({
    error: { code: "INTERNAL", message: isProd ? "Something went wrong" : String(err?.message ?? err) },
  });
};
