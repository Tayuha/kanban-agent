import { describe, expect, it } from "vitest"
import { addTag, createTask, defaultBoard, tagsOf } from "./board.ts"
import { renderTaskBriefMarkdown } from "./brief.ts"
import type { VcsSummary } from "./types.ts"

describe("renderTaskBriefMarkdown", () => {
  it("renders a full-mode English brief with metadata, blockers, notes, checklist, prompt, and git diff", () => {
    let board = addTag(defaultBoard(), "proj_1", "backend", "#5b8def")
    const tagID = tagsOf(board, "proj_1")[0]!.id
    board = createTask(board, {
      id: "task_blocker",
      title: "Provision database",
      branch: "feature/db",
      projectID: "proj_1",
      projectRoot: "/repo",
      projectName: "Alpha",
      categoryID: "todo",
      now: 1,
    })
    board = createTask(board, {
      id: "task_main",
      title: "Implement auth API",
      branch: "feature/auth",
      baseBranch: "main",
      worktreePath: "/wt/auth",
      projectID: "proj_1",
      projectRoot: "/repo",
      projectName: "Alpha",
      categoryID: "in-progress",
      revision: "R02",
      dueDate: "2099-12-31",
      assignee: "Ana Silva",
      approvalStatus: "waiting_client",
      tagIDs: [tagID],
      blockedBy: ["task_blocker"],
      harness: "claude-code",
      model: "claude-opus-5-6",
      notes: "Use timing-safe token comparison.",
      prompt: "Add JWT verification middleware and tests.",
      manualTodos: [
        { content: "Define schema", status: "completed", completed: true },
        { content: "Write middleware", status: "in_progress", completed: false },
        { content: "Add unit tests", status: "pending", completed: false },
      ],
      now: 2,
    })

    const task = board.tasks.find((item) => item.id === "task_main")!
    const vcsSummary: VcsSummary = {
      branch: "feature/auth",
      base: "main",
      additions: 42,
      deletions: 7,
      files: [
        { file: "src/auth.ts", status: "modified", additions: 30, deletions: 7 },
        { file: "src/auth.test.ts", status: "added", additions: 12, deletions: 0 },
      ],
    }

    const md = renderTaskBriefMarkdown(board, task, {
      locale: "en",
      mode: "full",
      vcsSummary,
    })

    expect(md).toContain("# Implement auth API")
    expect(md).toContain("- **Project:** Alpha")
    expect(md).toContain("- **Stage:** In progress")
    expect(md).toContain("- **Revision:** R02")
    expect(md).toContain("- **Due date:** 2099-12-31")
    expect(md).toContain("- **Assignee:** Ana Silva")
    expect(md).toContain("- **Approval:** Waiting client")
    expect(md).toContain("- **Tags:** backend")
    expect(md).toContain("- **Branch:** `feature/auth`")
    expect(md).toContain("- **Base branch:** `main`")
    expect(md).toContain("- **Directory / Worktree:** `/wt/auth`")
    expect(md).toContain("- **Harness:** claude-code")
    expect(md).toContain("- **Model:** claude-opus-5-6")
    expect(md).toContain("## Active blockers (1)")
    expect(md).toContain("- Provision database (Todo)")
    expect(md).toContain("## Notes\n\nUse timing-safe token comparison.")
    expect(md).toContain("## Checklist (1/3)")
    expect(md).toContain("- [ ] Write middleware *(in progress)*")
    expect(md).toContain("- [ ] Add unit tests")
    expect(md).toContain("- [x] Define schema")
    // Pending items appear before completed items
    expect(md.indexOf("- [ ] Write middleware")).toBeLessThan(md.indexOf("- [x] Define schema"))
    expect(md).toContain("## Prompt\n\nAdd JWT verification middleware and tests.")
    expect(md).toContain("## Changed files (Git diff)")
    expect(md).toContain("+42 / -7 (2 files)")
    expect(md).toContain("- `modified` `src/auth.ts` (+30 / -7)")
    expect(md).toContain("- `added` `src/auth.test.ts` (+12 / -0)")
  })

  it("renders a simple-mode PT-BR brief omitting git/prompt/diff sections", () => {
    let board = defaultBoard()
    board = createTask(board, {
      id: "task_arch",
      title: "Revisar planta baixa",
      branch: "feature/ignored-in-simple",
      baseBranch: "main",
      projectID: "proj_arch",
      projectRoot: "/projetos/casa",
      projectName: "Casa Verde",
      categoryID: "in-progress",
      revision: "R01",
      dueDate: "2099-06-15",
      assignee: "Equipe Arquitetura",
      approvalStatus: "internal",
      harness: "antigravity",
      model: "gemini-helium-high",
      prompt: "Should stay hidden in simple mode.",
      notes: "Conferir pé-direito livre.",
      manualTodos: [{ content: "Ajustar cotas", status: "pending", completed: false }],
      now: 1,
    })

    const task = board.tasks[0]!
    const md = renderTaskBriefMarkdown(board, task, {
      locale: "pt-BR",
      mode: "simple",
      vcsSummary: {
        additions: 10,
        deletions: 2,
        files: [{ file: "README.md", status: "modified", additions: 10, deletions: 2 }],
      },
    })

    expect(md).toContain("# Revisar planta baixa")
    expect(md).toContain("- **Projeto:** Casa Verde")
    expect(md).toContain("- **Etapa:** In progress")
    expect(md).toContain("- **Revisão:** R01")
    expect(md).toContain("- **Prazo:** 2099-06-15")
    expect(md).toContain("- **Responsável:** Equipe Arquitetura")
    expect(md).toContain("- **Aprovação:** Em revisão interna")
    expect(md).toContain("## Notas\n\nConferir pé-direito livre.")
    expect(md).toContain("## Checklist (0/1)")
    expect(md).toContain("- [ ] Ajustar cotas")
    expect(md).not.toContain("feature/ignored-in-simple")
    expect(md).not.toContain("Branch base")
    expect(md).not.toContain("Diretório / Worktree")
    expect(md).not.toContain("antigravity")
    expect(md).not.toContain("gemini-helium-high")
    expect(md).not.toContain("## Prompt")
    expect(md).not.toContain("README.md")
  })
})
