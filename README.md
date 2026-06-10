# weread-knowledge-sync

Export WeChat Reading data into a local Markdown knowledge base.

The tool treats WeChat Reading as a source, not as the center of the knowledge system. Books, questions, themes, and personal judgments remain the primary structure.

## What It Exports

- Shelf overview
- Reading status groups: finished, reading, not started, unknown
- Books with reading progress
- Personal highlights
- Personal thoughts and reviews
- Notebook index
- Sync summary
- BookId-to-file index for incremental sync

## Requirements

- Node.js 18+
- A WeChat Reading Agent API key, stored locally as `WEREAD_API_KEY`

## Configure

PowerShell:

```powershell
$env:WEREAD_API_KEY="wrk-..."
$env:WEREAD_EXPORT_DIR="D:\个人知识库\10-书籍\微信读书导入"
```

Optional helper:

```powershell
.\tools\setup-weread.ps1
```

The helper writes `WEREAD_API_KEY` to the current Windows user environment. It does not print the key.

## Usage

Search a book:

```powershell
node .\tools\weread-export.mjs search 现代性与大屠杀
```

Export one book:

```powershell
node .\tools\weread-export.mjs export 906852
```

Sync shelf and notebooks:

```powershell
node .\tools\weread-export.mjs sync
```

Show reading stats:

```powershell
node .\tools\weread-export.mjs stats monthly
```

## Output Structure

By default, output goes to:

```text
D:\个人知识库\10-书籍\微信读书导入
```

Set `WEREAD_EXPORT_DIR` to use another directory.

The sync command writes:

- `书架总览.md`
- `有笔记书目.md`
- `书籍索引.json`
- `阅读进度索引.json`
- `同步摘要.json`
- `书籍/*.md`

The shelf overview is grouped by reading status. This keeps the shelf from being mistaken for a finished-books list.

## Privacy

Do not commit exported Markdown files or API keys. They can contain private reading history, highlights, and personal notes.
