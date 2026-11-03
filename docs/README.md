# INFLOURA Documentation

INFLOURA is an AI marketing operating system designed to grow InstaFlow while maintaining architectural independence.

## Workspace Layout

```
infloura/
├── apps/
│   ├── web/                     # Web frontend application
│   └── api/                     # Backend API application
├── packages/
│   ├── agent-runtime/           # AI agent execution engine
│   ├── database/                # Database layer & client definitions
│   ├── schemas/                 # Shared data schemas and validation types
│   ├── tools/                   # Tool registry and integrations
│   └── shared/                  # Common utilities and constants
├── docs/                        # Project documentation
├── tests/
│   ├── unit/                    # Unit tests
│   ├── integration/             # Integration tests
│   └── evaluations/             # AI / Agent performance evaluations
├── .env.example                 # Environment variables template
├── .gitignore                   # Git ignore patterns
├── package.json                 # Monorepo root configuration & scripts
├── pnpm-workspace.yaml          # PNPM workspaces configuration
└── README.md                    # Project README
```
