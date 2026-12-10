import { Router } from "express";
import { requireCandidateView } from "../../middlewares/job-access.middleware";
import { requireManager } from "../../middlewares/role.middleware";
import { canViewCandidates } from "../../shared/auth/job-access";
import { z } from "zod";
import { rejectionService, RejectionError } from "./rejection.service";
import { db } from "../../db";
import { candidates } from "../../db/schema";
import { eq } from "drizzle-orm";
import logger from "../../utils/logger";
import { getErrorMessage, safeErrorMessage } from "../../utils/error.utils";

const router: Router = Router();

// ── Rejection routes ───────────────────────────────────────────────────────

const rejectSchema = z
  .object({
    reason: z.string().trim().min(1, "Reason is required").max(255),
    internalNote: z.string().max(2000).optional().nullable(),
    templateId: z.number().int().positive().optional().nullable(),
    emailStatus: z.enum(["not_sent", "draft", "sent"]).default("not_sent"),
    delayMinutes: z.number().int().min(0).max(10080).optional(),
  })
  .refine((value) => value.emailStatus !== "sent" || !!value.templateId, {
    path: ["templateId"],
    message: "Template is required when sending email",
  }).refine((value) => !value.delayMinutes || value.emailStatus === "sent", {
    path: ["delayMinutes"], message: "A delay requires an email to be sent",
  });

const bulkRejectSchema = z.object({
  candidateIds: z
    .array(z.number().int().positive())
    .min(1, "Pick at least one candidate")
    .max(200, "Reject at most 200 candidates at a time"),
  reason: z.string().trim().min(1, "Reason is required").max(255),
});

// POST /candidates/bulk/reject — reject several candidates with one reason, sending no email.
// Each is its own transaction, so one that cannot be rejected does not stop the rest.
router.post("/candidates/bulk/reject", requireManager, async (req, res) => {
  const parsed = bulkRejectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors });
    return;
  }
  if (!(await canViewCandidates(req.user, parsed.data.candidateIds))) {
    res.status(403).json({ error: "You do not have access to some of these candidates" });
    return;
  }
  const rejected: number[] = [];
  const failed: { id: number; error: string }[] = [];
  for (const id of new Set(parsed.data.candidateIds)) {
    try {
      await rejectionService.reject(
        {
          candidateId: id,
          reason: parsed.data.reason,
          internalNote: null,
          templateId: null,
          emailStatus: "not_sent",
        },
        req.user.id,
      );
      rejected.push(id);
    } catch (error) {
      // Say why a candidate was skipped when that is expected; keep database errors out of the reply.
      if (error instanceof RejectionError) {
        failed.push({ id, error: error.message });
      } else {
        logger.error(`Bulk rejection failed for candidate ${id} - user ${req.user.id}: ${getErrorMessage(error)}`);
        failed.push({ id, error: "Failed to reject candidate" });
      }
    }
  }
  logger.info(`Bulk rejection: rejected=${rejected.length}, failed=${failed.length} by user ${req.user.id}`);
  res.status(200).json({ data: { rejected, failed } });
});

// POST /candidates/:id/reject — reject a candidate
router.post("/candidates/:id/reject", requireManager, requireCandidateView("id"), async (req, res) => {
  try {
    const id = parseInt((req.params.id ?? "").toString());
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid candidate ID" });
      return;
    }

    const parsed = rejectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Validation failed",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    // Look up candidate for email and context
    const [candidate] = await db
      .select()
      .from(candidates)
      .where(eq(candidates.id, id));

    if (!candidate) {
      res.status(404).json({ error: "Candidate not found" });
      return;
    }

    const rejection = await rejectionService.reject(
      {
        candidateId: id,
        reason: parsed.data.reason,
        internalNote: parsed.data.internalNote ?? null,
        templateId: parsed.data.templateId ?? null,
        emailStatus: parsed.data.emailStatus,
        delayMinutes: parsed.data.delayMinutes,
      },
      req.user.id,
    );

    res.status(201).json({ data: rejection });
  } catch (error) {
    logger.error(`Failed to reject candidate ${req.params.id}: ${getErrorMessage(error)}`);
    res.status(400).json({ error: error instanceof RejectionError ? error.message : safeErrorMessage(error, "Failed to reject candidate") });
  }
});

// POST /candidates/:id/unreject — restore a rejected candidate
router.post("/candidates/:id/unreject", requireManager, requireCandidateView("id"), async (req, res) => {
  try {
    const id = parseInt((req.params.id ?? "").toString());
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid candidate ID" });
      return;
    }

    const result = await rejectionService.unreject(id, req.user.id);
    res.status(200).json({ data: result });
  } catch (error) {
    logger.error(`Failed to unreject candidate ${req.params.id}: ${getErrorMessage(error)}`);
    res.status(400).json({ error: error instanceof RejectionError ? error.message : safeErrorMessage(error, "Failed to unreject candidate") });
  }
});

// GET /candidates/:id/rejections — get rejection history
router.get("/candidates/:id/rejections", requireCandidateView("id"), async (req, res) => {
  try {
    const id = parseInt((req.params.id ?? "").toString());
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid candidate ID" });
      return;
    }

    const rejections = await rejectionService.getByCandidate(id);
    res.status(200).json({ data: rejections });
  } catch (error) {
    logger.error(`Failed to fetch rejections: ${getErrorMessage(error)}`);
    res.status(500).json({ error: "Failed to fetch rejections" });
  }
});

export default router;
