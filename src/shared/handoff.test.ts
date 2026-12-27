import { describe, expect, it } from "vitest"
import { editorUri, renderCommandTemplate, safeExternalUrl, shellQuote } from "./handoff.ts"

describe("shellQuote", () => {
  it("leaves simple tokens unquoted and safely quotes spaces and single quotes", () => {
    expect(shellQuote("/tmp/repo")).toBe("/tmp/repo")
    expect(shellQuote("/tmp/my repo")).toBe("'/tmp/my repo'")
    expect(shellQuote("it's done")).toBe("'it'\\''s done'")
    expect(shellQuote("")).toBe("''")
  })
})

describe("editorUri", () => {
  it("builds URIs for built-in editors", () => {
    expect(editorUri("vscode", "/home/me/my repo")).toBe("vscode://file/home/me/my%20repo")
    expect(editorUri("cursor", "/home/me/repo")).toBe("cursor://file/home/me/repo")
    expect(editorUri("zed", "/home/me/repo")).toBe("zed://file/home/me/repo")
  })

  it("supports allowed custom URI schemes and blocks dangerous schemes", () => {
    expect(editorUri("custom", "/home/me/repo", "windsurf://file{{dir}}")).toBe("windsurf://file/home/me/repo")
    expect(editorUri("custom", "/home/me/repo", "javascript:alert('{{rawDir}}')")).toBeUndefined()
    expect(editorUri("custom", "/home/me/repo", "data:text/html,hi")).toBeUndefined()
    expect(editorUri("custom", "/home/me/repo", "")).toBeUndefined()
  })
})

describe("renderCommandTemplate", () => {
  it("renders shell-quoted substitutions and cleans dangling &&", () => {
    expect(
      renderCommandTemplate("cd {{dir}} && {{harness}} {{prompt}}", {
        dir: "/tmp/my worktree",
        harness: "claude",
        prompt: "Fix the bug's edge case",
      }),
    ).toBe("cd '/tmp/my worktree' && claude 'Fix the bug'\\''s edge case'")

    expect(
      renderCommandTemplate("cd {{dir}} && {{harness}}", {
        dir: "/tmp/repo",
      }),
    ).toBe("cd /tmp/repo")

    expect(
      renderCommandTemplate("cd {{dir}} && {{harness}} --model {{model}} {{prompt}}", {
        dir: "/tmp/repo",
        harness: "claude-code",
        model: "claude-opus-5-6",
        prompt: "Review diff",
      }),
    ).toBe("cd /tmp/repo && claude-code --model claude-opus-5-6 'Review diff'")

    expect(
      renderCommandTemplate("cd {{dir}} && {{harness}} --model {{model}}", {
        dir: "/tmp/repo",
        harness: "unsloth",
        model: "qwen-4 special's",
      }),
    ).toBe("cd /tmp/repo && unsloth --model 'qwen-4 special'\\''s'")
  })
})

describe("safeExternalUrl", () => {
  it("allows http and https URLs only", () => {
    expect(safeExternalUrl("https://github.com/Tayuha/kanban-agent")).toBe("https://github.com/Tayuha/kanban-agent")
    expect(safeExternalUrl("http://localhost:3000/pr/1")).toBe("http://localhost:3000/pr/1")
    expect(safeExternalUrl("javascript:alert(1)")).toBeUndefined()
    expect(safeExternalUrl("file:///etc/passwd")).toBeUndefined()
    expect(safeExternalUrl("not a url")).toBeUndefined()
  })
})
