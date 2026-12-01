# @vellum/eval

## 0.1.11

### Patch Changes

- Updated dependencies [[`499682b`](https://github.com/MLGBJDLW/vellum/commit/499682bc1a4c51e3dbc8d0d1a545a97d1461905e)]:
  - @vellum/core@0.4.5

## 0.1.10

### Patch Changes

- Updated dependencies:
  - @vellum/core@0.4.4
  - @vellum/shared@0.1.3
  - @vellum/provider@0.7.0

## 0.1.9

### Patch Changes

- Updated dependencies [`049d993`, `049d993`]:
  - @vellum/core@0.4.3
  - @vellum/provider@0.6.0
  - @vellum/shared@0.1.2

## 0.1.8

### Patch Changes

- Updated dependencies [`0af96f4`, `ee3651c`]:
  - @vellum/provider@0.5.1
  - @vellum/core@0.4.2

## 0.1.7

### Patch Changes

- Updated dependencies []:
  - @vellum/core@0.4.1

## 0.1.6

### Patch Changes

- Updated dependencies [`0c56c85`]:
  - @vellum/core@0.4.0
  - @vellum/provider@0.5.0

## 0.1.5

### Patch Changes

- Updated dependencies [[`c194fa5`](https://github.com/MLGBJDLW/vellum/commit/c194fa5cead41ec7e8993a4c274837237520fd77)]:
  - @vellum/core@0.3.1
  - @vellum/provider@0.4.3

## 0.1.4

### Patch Changes

- Updated dependencies [`adc7f89`]:
  - @vellum/core@0.3.0
  - @vellum/provider@0.4.2

## 0.1.3

### Patch Changes

- Updated dependencies:
  - @vellum/core@0.2.2
  - @vellum/provider@0.4.1

## 0.1.2

### Patch Changes

- Updated dependencies [[`29d57e4`](https://github.com/MLGBJDLW/vellum/commit/29d57e424fcd2c1561c116b661be69fe4030865b)]:
  - @vellum/core@0.2.1
  - @vellum/provider@0.4.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`3e393db`](https://github.com/MLGBJDLW/vellum/commit/3e393db36c44f6346d4d1e74232aefb8da940f69)]:
  - @vellum/core@0.2.0
  - @vellum/provider@0.3.0
  - @vellum/shared@0.1.1

## 0.1.0

### Minor Changes

- [`b9eee03`](https://github.com/MLGBJDLW/vellum/commit/b9eee03cbe78c884814703fd76823e6b64aeaa65) Thanks [@MLGBJDLW](https://github.com/MLGBJDLW)! - ### feat(eval)

  - New @vellum/eval package: Agent Evaluation Framework V3
  - Task definition and loading with Zod schema validation
  - EvalHarness for isolated evaluation environments
  - ResultChecker with V3 fixes: weighted scores, LLM Judge support
  - Reporter with pass@K metrics and regression detection
  - Token and cost tracking per evaluation run
  - Progress events for TUI integration

  ### feat(provider)

  - Added MockProvider for deterministic testing and evaluation

  ### feat(cli)

  - New `eval` command with full options: --task, --model, --temperature, --samples
  - Three example tasks included: easy, medium, hard difficulty levels

### Patch Changes

- Updated dependencies [[`b9eee03`](https://github.com/MLGBJDLW/vellum/commit/b9eee03cbe78c884814703fd76823e6b64aeaa65)]:
  - @vellum/provider@0.2.0
  - @vellum/core@0.1.15
