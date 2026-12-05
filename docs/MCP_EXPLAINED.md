# Model Context Protocol (MCP) Explained

## What Is MCP?
The **Model Context Protocol (MCP)** is an open protocol that standardizes how AI clients (such as IDE assistants or agent hosts) discover and invoke external capabilities safely over JSON-RPC 2.0.

Instead of writing custom, one-off glue code for every AI tool, an application exposes an **MCP Server** that any compatible **MCP Client** can connect to.

## Core MCP Concepts
- **MCP Server**: A lightweight process or HTTP service that advertises capabilities and executes validated requests.
- **Tools**: Callable actions with a name, description, and JSON Schema for inputs/outputs (for example, `users_controller_list_users` or `get_order`).
- **Resources**: Read-only data items an MCP server can expose by URI (CodeForge focuses on generating **Tools** from your codebase).
- **Prompts**: Reusable prompt templates an MCP server can offer to clients.

## How Client-Server Communication Works

```mermaid
sequenceDiagram
    participant Client as MCP Client
    participant Server as Generated MCP Server
    Client->>Server: initialize (JSON-RPC 2.0)
    Server-->>Client: capabilities (tools)
    Client->>Server: tools/list
    Server-->>Client: approved tools + JSON Schemas
    Client->>Server: tools/call (name, arguments)
    Server->>Server: Ajv Draft 2020-12 input check & policy gate
    Server-->>Client: scrubbed result (redactRuntimeText)
```

An MCP client first handshakes with `initialize`, discovers available tools and their Draft 2020-12 schemas via `tools/list`, and then invokes individual tools via `tools/call` while the server validates arguments and scrubs sensitive output.

## How CodeForge Generates MCP Tools

```mermaid
flowchart TD
    Manifest[".codeforge/manifest.json"] --> Plan["Tool Blueprint Planner"]
    Plan --> Gate{"Approval & Risk Gate"}
    Gate -->|"critical / unknown"| Block["Blocked (Never Registered)"]
    Gate -->|"high without opt-in"| Exclude["Excluded by Default"]
    Gate -->|"low / medium (or opted-in high)"| Emit["Emit TS Server / Python Bridge"]
    Emit --> Validate["Generated Project Validator"]
```

CodeForge reads `.codeforge/manifest.json`, builds tool blueprints, and applies its risk gate: `critical` and `unknown` tools are always blocked, `high`-risk tools are excluded unless `--include-high-risk` is passed, and approved tools are emitted into a standalone TypeScript MCP server with Ajv validation and output redaction.

## How Generated Tools Are Tested & Connected
1. **Offline Testing**: Run `node apps/cli/dist/index.js test --path <project>` or `test --generated <dir>` to verify Draft 2020-12 input/output schemas and mocked adapter behavior offline.
2. **Connecting Compatible Clients**: Configure your MCP client to launch `node apps/cli/dist/index.js serve --mode local --path <generated-dir> --transport stdio` (for local `stdio` clients) or point a hosted client at `HostedGatewayServer` over HTTPS (`streamable_http`).
