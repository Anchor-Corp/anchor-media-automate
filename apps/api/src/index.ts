import { Hono } from "hono";
import { cors } from "hono/cors";
import type { AgentRun, Post } from "@ama/shared";
import type { Repository } from "@ama/db";
import { agentRunRequestSchema } from "@ama/shared";
import { createAgentRunner } from "@ama/integrations";
import { z } from "zod";
import { requireSession, sessionRoutes } from "./lib/auth";
import { runDueAutoRuns } from "./lib/auto-run";
import { failStalledGenerations } from "./lib/generation-sweep";
import { publishDuePosts, refreshExpiringTokens } from "./lib/instagram-publish";
import { createCanva, createRepo, type Bindings } from "./lib/env";
import { accountRoutes } from "./routes/accounts";
import { creationRoutes, runGenerationJob, type GenerationJob } from "./routes/creation";
import { ideationRoutes } from "./routes/ideation";
import { imageRoutes } from "./routes/images";
import { instagramRoutes } from "./routes/instagram";

/** Must match the second entry of `triggers.crons` in wrangler.jsonc. */
const PUBLISH_CRON = "*/10 * * * *";

const app = new Hono<{ Bindings: Bindings }>();
app.use("*", async (c, next) => {
  const origin = c.env.ALLOWED_ORIGIN ?? "*";
  return cors({ origin })(c, next);
});

// Open to anyone: the login itself and the health check. Everything registered after requireSession needs a login.
app.route("/", sessionRoutes);

app.get("/health", (c) => {
  return c.json({
    ok: true,
    service: "ama-api",
    mode: "openai-agents",
    dataStore:
      c.env.TURSO_DATABASE_URL && c.env.TURSO_AUTH_TOKEN ? "turso" : "mock",
    integrations: {
      openai: Boolean(c.env.OPENAI_API_KEY),
      canva: Boolean(c.env.CANVA_CLIENT_ID && c.env.CANVA_CLIENT_SECRET),
      instagram: true
    }
  });
});

app.use("*", requireSession);

app.route("/", ideationRoutes);
app.route("/", creationRoutes);
app.route("/", imageRoutes);
app.route("/", accountRoutes);
app.route("/", instagramRoutes);

app.get("/jobs", async (c) => {
  const repo = createRepo(c.env);
  return c.json({ items: await repo.listJobs(), mode: repo.mode });
});

app.get("/posts", async (c) => {
  const repo = createRepo(c.env);
  return c.json({ items: await repo.listPosts(), mode: repo.mode });
});

app.get("/posts/:id", async (c) => {
  const repo = createRepo(c.env);
  const post = await repo.getPost(c.req.param("id"));
  if (!post) {
    return c.json({ error: "Post not found" }, 404);
  }
  return c.json(post);
});

app.get("/accounts/:id/config", async (c) => {
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) {
    return c.json({ error: "Account not found" }, 404);
  }
  return c.json({ item: account, mode: repo.mode });
});

app.post("/agent/run", async (c) => {
  const parsed = agentRunRequestSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  const repo = createRepo(c.env);
  const runner = createAgentRunner({
    openAiApiKey: c.env.OPENAI_API_KEY
  });
  const output = await runner.run(parsed.data, {
    getCandidateJobs: async () => get_candidate_jobs(repo),
    getPreviousPosts: async (accountId, limit) => get_previous_posts(repo, accountId, limit),
    getAccountConfig: async (accountId) => get_account_config(repo, accountId),
    createPostDraft: async (input) => {
      const preview = create_post_draft_preview({
        ...input,
        assets: []
      });
      return { post: preview };
    },
    regeneratePost: async (post) => regenerate_post(runner, post)
  });

  const created = await create_post_draft(repo, output.post);
  const run: AgentRun = {
    id: `run_${crypto.randomUUID()}`,
    accountId: parsed.data.accountId,
    createdPostId: created.post.id,
    summary: output.summary,
    outputJson: {
      reasoning: output.reasoning,
      outputPost: output.post
    }
  };
  await repo.createAgentRun(run);

  return c.json({
    mode: runner.mode,
    summary: output.summary,
    item: created.post,
    assets: created.assets,
    reasoning: output.reasoning
  });
});

app.post("/agent/regenerate", async (c) => {
  const bodySchema = z.object({ postId: z.string().min(1) });
  const parsed = bodySchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const repo = createRepo(c.env);
  const detail = await repo.getPost(parsed.data.postId);
  if (!detail) {
    return c.json({ error: "Post not found" }, 404);
  }

  const runner = createAgentRunner({
    openAiApiKey: c.env.OPENAI_API_KEY
  });
  const updated = await regenerate_post(runner, detail.post);
  const saved = await repo.updatePost(updated.id, {
    title: updated.title,
    caption: updated.caption,
    status: updated.status
  });
  return c.json({ item: saved ?? updated, mode: runner.mode });
});

async function get_candidate_jobs(repo: Repository) {
  return repo.listJobs();
}

async function get_previous_posts(repo: Repository, accountId: string, limit: number) {
  return repo.listPostsByAccount(accountId, limit);
}

async function get_account_config(repo: Repository, accountId: string) {
  return repo.getAccount(accountId);
}

async function create_post_draft(
  repo: Repository,
  input: {
    accountId: string;
    title: string;
    caption: string;
    assets: Array<{ imageUrl: string; canvaDesignId?: string }>;
  }
) {
  return repo.createPostDraft(input);
}

function create_post_draft_preview(input: {
  accountId: string;
  title: string;
  caption: string;
  assets: Array<{ imageUrl: string; canvaDesignId?: string }>;
}): Post {
  const now = new Date().toISOString();
  return {
    id: `preview_${crypto.randomUUID()}`,
    accountId: input.accountId,
    title: input.title,
    caption: input.caption,
    status: "draft",
    createdAt: now,
    updatedAt: now
  };
}

async function regenerate_post(
  runner: ReturnType<typeof createAgentRunner>,
  post: Post
) {
  return runner.regenerate(post, {
    getCandidateJobs: async () => [],
    getPreviousPosts: async () => [],
    getAccountConfig: async () => null,
    createPostDraft: async () => ({ post }),
    regeneratePost: async () => post
  });
}

// Served under /api so the web app and API can share one hostname.
const root = new Hono<{ Bindings: Bindings }>();
root.route("/api", app);

export default {
  fetch: root.fetch,
  // Two crons (see wrangler.jsonc): hourly auto-run of ideas + content, and a 10-minute publisher
  // for due scheduled posts plus Instagram token refresh. They never share an invocation, so a
  // post can't be picked up twice.
  // Post generation jobs (see enqueueGeneration in routes/creation.ts). One job per invocation; generation
  // records its own failures on the post, so a finished job is always acked. Only an invocation the runtime
  // cuts off (CPU, memory, time) goes unacked, and the queue runs it again (max_retries in wrangler.jsonc).
  async queue(batch: MessageBatch<GenerationJob>, env: Bindings) {
    for (const message of batch.messages) {
      await runGenerationJob(env, message.body);
      message.ack();
    }
  },
  async scheduled(controller: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    if (controller.cron === PUBLISH_CRON) {
      ctx.waitUntil(
        (async () => {
          const now = new Date(controller.scheduledTime);
          for (const r of (await publishDuePosts(env, now)).filter((x) => !x.ok)) {
            console.error(`publish failed for ${r.postId}: ${r.error}`);
          }
          await refreshExpiringTokens(env, now);
          for (const postId of await failStalledGenerations(env, now)) {
            console.error(`generation stalled for ${postId}: marked failed`);
          }
        })()
      );
      return;
    }
    ctx.waitUntil(
      runDueAutoRuns(env, new Date(controller.scheduledTime)).then((results) => {
        for (const r of results.filter((x) => !x.ok)) {
          console.error(`auto-run failed for ${r.accountId}: ${r.error}`);
        }
      })
    );
  }
};
