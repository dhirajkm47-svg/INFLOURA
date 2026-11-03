# INFLOURA

INFLOURA is a separate AI marketing operating system designed to grow InstaFlow. It is architecturally independent from the InstaFlow application.

## Monorepo Architecture

```
infloura/
├── apps/
│   ├── web/                     # Web frontend
│   └── api/                     # Backend API
├── packages/
│   ├── agent-runtime/           # Agent execution and orchestration
│   ├── database/                # Database models and client access
│   ├── schemas/                 # Domain models and validation schemas
│   ├── tools/                   # Integrations and tool bindings
│   └── shared/                  # Common utilities and constants
├── docs/                        # Project documentation
├── tests/
│   ├── unit/                    # Unit tests
│   ├── integration/             # Integration tests
│   └── evaluations/             # Agent evaluation suites
├── .env.example
├── .gitignore
├── package.json
├── pnpm-workspace.yaml
└── README.md
```

## Getting Started

### Prerequisites

- Node.js >= 20.x
- pnpm >= 9.x

### Installation

```bash
pnpm install
```

### Build & Type Checking

```bash
# Build all packages and applications
pnpm run build

# Type-check across the monorepo
pnpm run type-check
```

### Development

```bash
# Start all apps and packages in development mode
pnpm run dev
```
