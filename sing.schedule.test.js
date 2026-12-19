"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);

async function main() {
  let task, ignoreNotifies = false, ignoreStatus = false;
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const data = text ? JSON.parse(text) : {};
    if (req.method === "GET" && req.url.startsWith("/v2/checklist-item?")) {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ checklistItems: [
        { id: "CH-1", title: "First", done: true, parentOrder: 1 },
        { id: "CH-2", title: "Second", done: false, parentOrder: 2 },
      ] }));
      return;
    }
    requests.push({ method: req.method, data });
    res.setHeader("Content-Type", "application/json");
    if ("notify" in data || "id" in data) {
      res.writeHead(400).end(JSON.stringify({ message: "property should not exist" }));
      return;
    }
    if (req.method === "POST" && req.url.startsWith("/v2/task/T-reminder/")) {
      if (!ignoreStatus && req.url === "/v2/task/T-reminder/complete") task.checked = 1;
      if (!ignoreStatus && req.url === "/v2/task/T-reminder/archive") task.journalDate = new Date().toISOString();
      res.end(JSON.stringify(task));
      return;
    }
    if (req.method === "POST") task = { id: "T-reminder", deadline: "2026-12-01T21:00:00.000Z", ...data };
    if (req.method === "PATCH") {
      if (ignoreNotifies) delete data.notifies;
      Object.assign(task, data);
    }
    res.end(JSON.stringify(task));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const env = { ...process.env, SINGULARITY_BASE_URL: `http://127.0.0.1:${server.address().port}`, SINGULARITY_ACCESS_TOKEN: "test-token" };
  const cli = (...args) => run(process.execPath, [require.resolve("./sing.js"), ...args], { env });
  try {
    const checklist = await cli("checklist", "T-test", "--list");
    assert.deepEqual(checklist.stdout.trim().split("\n").map(line => JSON.parse(line).checked), [true, false]);

    const created = await cli("create", "--title", "Сделать сброс в Codex", "--date", "2026-11-06", "--time", "20:00", "--notify", "0");
    assert.match(created.stdout, /T-reminder/);
    assert.deepEqual(requests.map((r) => r.method), ["POST", "GET"]);
    assert.equal(task.start, "2026-11-06T17:00:00.000Z");
    assert.equal(task.useTime, true);
    assert.deepEqual(task.notifies, [0]);

    await cli("start", "T-reminder", "--date", "2026-11-07", "--time", "00:10", "--notify", "0,60");
    assert.equal(task.start, "2026-11-06T21:10:00.000Z");
    assert.deepEqual(task.notifies, [60, 0]);
    const deadline = task.deadline;
    await cli("start", "T-reminder", "--date", "2026-11-08");
    assert.deepEqual(task.notifies, [60, 0]);
    assert.equal(task.deadline, deadline);

    const count = requests.length;
    await assert.rejects(cli("create", "--title", "Invalid", "--date", "2026-02-30"), { code: 1 });
    assert.equal(requests.length, count, "invalid input must not reach API");
    ignoreNotifies = true;
    await assert.rejects(cli("start", "T-reminder", "--date", "2026-11-06", "--time", "20:00", "--notify", "15"),
      (e) => e.code === 1 && e.stderr.includes("API не сохранил notifies"));
    const compact = await cli("task", "T-reminder", "--fields", "id,title");
    assert.deepEqual(JSON.parse(compact.stdout), {id: task.id, title: task.title});
    assert.equal(compact.stdout.trim().split("\n").length, 1);
    await assert.rejects(cli("task", "T-reminder", "--fields"), {code: 1});
    await assert.rejects(cli("task", "T-reminder", "--fields", "note", "--json"), {code: 1});
    for (const action of ["done","archive"]) {
      task = {id:"T-reminder", checked:0, complete:1, note:"keep"};
      ignoreStatus = true;
      await assert.rejects(cli(action, task.id), e => e.code === 1 && e.stderr.includes("не подтвердил"));
      ignoreStatus = false;
      const start = requests.length;
      await cli(action, task.id);
      await cli(action, task.id);
      assert.deepEqual(requests.slice(start).map(r => r.method), ["GET","POST","GET","GET"]);
      assert.equal(task.checked, action === "done" ? 1 : 0);
      assert.equal(!!task.journalDate, action === "archive");
      assert.equal(task.deleteDate, undefined);
      assert.equal(task.note, "keep");
    }
    for (const status of [{deleteDate:"x"},{checked:2},{journalDate:"x"}]) {
      task = {id:"T-reminder", checked:0, ...status};
      const start = requests.length;
      await assert.rejects(cli("done", task.id), {code:1});
      assert.deepEqual(requests.slice(start).map(r => r.method), ["GET"]);
    }
    console.log("Reminder and status CLI integration checks passed");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
