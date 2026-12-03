// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  applyTextOutputValve,
  EXIT_CODES,
  GAME_ID,
  isRecord,
  POE1_INSTALL_URL,
  POE1_PRODUCT,
  poe1Redirect,
  projectPayload,
  redactJsonValue,
  redactSecrets,
  renderProjectedMarkdown,
  toAppError,
} from "@pob4agents/core";
import type { CliErrorEnvelope } from "@pob4agents/schema";
import { currentLang } from "@pob4agents/updater";
import type { CliCommandContext } from "./types.js";

export function normalizeCliEnvelope(
  payload: Readonly<Record<string, unknown>>,
  okOverride?: boolean,
): Record<string, unknown> {
  const existingOk = payload.ok;
  const resolvedOk = typeof existingOk === "boolean" ? existingOk : (okOverride ?? true);
  const resolvedGame =
    typeof payload.game === "string" && payload.game.length > 0 ? payload.game : GAME_ID;
  const out: Record<string, unknown> = {
    ok: resolvedOk,
    game: resolvedGame,
  };
  if (Object.hasOwn(payload, "redTextGate") && payload.redTextGate !== undefined) {
    out.redTextGate = payload.redTextGate;
  }
  for (const [key, val] of Object.entries(payload)) {
    if (key !== "ok" && key !== "game" && key !== "redTextGate" && key !== "__proto__") {
      out[key] = val;
    }
  }
  return out;
}

export interface EmitOutputOptions {
  readonly allowedSections?: readonly string[] | undefined;
  readonly skipProjection?: boolean | undefined;
  readonly rev?: string | number | undefined;
  readonly commandKey?: string | undefined;
}

function writeSinkText(ctx: CliCommandContext, text: string): void {
  const safeText = redactSecrets(text);
  const outPath = ctx.flags.outPath;
  if (outPath !== undefined && outPath.trim().length > 0) {
    const resolved = path.resolve(ctx.cwd, outPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const withNewline = safeText.endsWith("\n") ? safeText : `${safeText}\n`;
    fs.writeFileSync(resolved, withNewline, "utf8");
    ctx.io.stderr(`Wrote ${resolved}\n`);
    return;
  }
  ctx.io.stdout(safeText.endsWith("\n") ? safeText : `${safeText}\n`);
}

export function emitCommandOutput(
  ctx: CliCommandContext,
  payload: Readonly<Record<string, unknown>>,
  markdownText?: string | undefined,
  options: EmitOutputOptions = {},
): number {
  let effectivePayload = normalizeCliEnvelope(payload, true);
  let effectiveMd = markdownText;

  const hasProjection =
    options.skipProjection !== true &&
    ((ctx.flags.section !== undefined && ctx.flags.section.trim().length > 0) ||
      (ctx.flags.fields !== undefined && ctx.flags.fields.trim().length > 0));

  if (hasProjection) {
    const envelopeKeys = Object.hasOwn(effectivePayload, "redTextGate")
      ? (["ok", "game", "redTextGate"] as const)
      : undefined;
    effectivePayload = projectPayload(effectivePayload, {
      sectionsRaw: ctx.flags.section,
      fieldsRaw: ctx.flags.fields,
      allowedSections: options.allowedSections,
      envelopeKeys,
    });
    if (!ctx.flags.json) {
      effectiveMd = renderProjectedMarkdown(effectivePayload, {
        sectionsRaw: ctx.flags.section,
        fieldsRaw: ctx.flags.fields,
      });
    }
  }

  if (ctx.flags.json || effectiveMd === undefined) {
    // `#TG-TS4` invariant #2: NEVER alter `--json` output with the text output safety valve.
    const redacted = redactJsonValue(effectivePayload);
    const serialized = ctx.flags.compact
      ? JSON.stringify(redacted)
      : JSON.stringify(redacted, null, 2);
    writeSinkText(ctx, serialized);
    return EXIT_CODES.OK;
  }

  // `#TG-TS4` high-water text safety valve (human-readable Markdown only, zero disk spills).
  const safeMd = redactSecrets(effectiveMd);
  const valved =
    options.rev !== undefined
      ? ctx.outputValveTracker.evaluate(safeMd, {
          isJson: false,
          rev: options.rev,
          commandKey: options.commandKey ?? ctx.command,
        })
      : applyTextOutputValve(safeMd, {
          isJson: false,
          commandKey: options.commandKey ?? ctx.command,
        });
  writeSinkText(ctx, valved.text);
  return EXIT_CODES.OK;
}

export function emitPlainText(ctx: CliCommandContext, text: string): number {
  const safeText = redactSecrets(text);
  const valved = applyTextOutputValve(safeText, {
    isJson: false,
    commandKey: ctx.command,
  });
  writeSinkText(ctx, valved.text);
  return EXIT_CODES.OK;
}

export function normalizeCliExitCode(rawCode: number): number {
  if (rawCode === 0) {
    return EXIT_CODES.OK;
  }
  if (rawCode >= EXIT_CODES.ENGINE_UNAVAILABLE) {
    return EXIT_CODES.ENGINE_UNAVAILABLE;
  }
  return EXIT_CODES.INVALID_ARGS;
}

/** PoE1 input names the PoE1 product (`details.otherProduct`), never a `pob` command. */
function withPoe1Product(envelope: CliErrorEnvelope): CliErrorEnvelope {
  if (envelope.details?.detectedGame !== "poe1") {
    return envelope;
  }
  return {
    ...envelope,
    details: {
      ...envelope.details,
      otherProduct: { name: POE1_PRODUCT, installUrl: POE1_INSTALL_URL },
    },
  };
}

/** The display language for a refusal; a broken runtime config must not hide the refusal itself. */
function humanLang(): string {
  try {
    return currentLang();
  } catch {
    return "en";
  }
}

function redactErrorEnvelope(envelope: CliErrorEnvelope): CliErrorEnvelope {
  const out: CliErrorEnvelope = {
    ok: false,
    game: envelope.game,
    errorKind: envelope.errorKind,
    code: envelope.code,
    error: redactSecrets(envelope.error),
  };
  if (envelope.hint !== undefined) {
    out.hint = redactSecrets(envelope.hint);
  }
  if (envelope.remediation !== undefined) {
    out.remediation = redactSecrets(envelope.remediation);
  }
  if (envelope.equivalentCommand !== undefined) {
    out.equivalentCommand = redactSecrets(envelope.equivalentCommand);
  }
  if (envelope.ruleId !== undefined) {
    out.ruleId = envelope.ruleId;
  }
  if (envelope.details !== undefined) {
    const redacted = redactJsonValue(envelope.details);
    if (isRecord(redacted)) {
      out.details = redacted;
    }
  }
  return out;
}

export function emitCliError(err: unknown, ctx: Pick<CliCommandContext, "flags" | "io">): number {
  const appErr = toAppError(err);
  const exitCode = normalizeCliExitCode(appErr.exitCode);
  const envelope = withPoe1Product(redactErrorEnvelope(appErr.toCliErrorEnvelope()));

  if (ctx.flags.json) {
    const serialized = ctx.flags.compact
      ? JSON.stringify(envelope)
      : JSON.stringify(envelope, null, 2);
    ctx.io.stdout(`${serialized}\n`);
    return exitCode;
  }

  const lines = [`[${envelope.code}] ${envelope.error}`];
  if (envelope.hint !== undefined && envelope.hint.length > 0) {
    lines.push(`Hint: ${envelope.hint}`);
  }
  if (envelope.details?.otherProduct !== undefined) {
    lines.push(poe1Redirect(humanLang()));
  }
  ctx.io.stderr(`${lines.join("\n")}\n`);
  return exitCode;
}
