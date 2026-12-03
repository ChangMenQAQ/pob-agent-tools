// SPDX-License-Identifier: GPL-3.0-only
import { type CliRunOptions, runCli } from "@pob4agents/pob2-cli";

export interface CliCapture {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Run the CLI in-process and collect what it writes. */
export async function captureCli(
  argv: readonly string[],
  options: CliRunOptions = {},
): Promise<CliCapture> {
  let stdout = "";
  let stderr = "";
  const code = await runCli(
    argv,
    {
      stdout: (chunk) => {
        stdout += chunk;
      },
      stderr: (chunk) => {
        stderr += chunk;
      },
    },
    options,
  );
  return { code, stdout, stderr };
}
