# Enlogada Clinic Management System: frontend

## Node.js versions

Supported: **Node.js 24 (LTS) and Node.js 25.** The project was built on Node 24, and this checkout runs
on Node 25.9. Nothing older is supported: the backend's unit tests use Node's built-in test runner
(`node --test` with a glob).

## Unit tests

```bash
npm run test:unit        # vitest, about 1.5 s
```

The script runs vitest with `--pool=vmThreads` [1.204.0]. Without it, on Windows, every file failed with
`TypeError: Cannot read properties of undefined (reading 'config')` whenever the terminal's folder was
spelled with a lowercase drive letter (`c:\Users\...`, which VS Code's terminal and Git Bash both give).
Vitest was then loaded twice, once per spelling, and each test file talked to the copy that was not
running it. Setting `root` does not help, because the second copy is loaded before the config is read;
the `vm` pools load each file in its own context and do not hit it. It had been put down to Node 25.9,
but on 25.9 an uppercase `C:\` passed with the default pool and a lowercase `c:\` failed every time.

The end-to-end suite (`npm test`, Playwright) is described in `tests/e2e/README.md` and in the project's
`CLAUDE.md`.

---

## About the Vite template

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and Oxlint's TypeScript related rules in your project.
