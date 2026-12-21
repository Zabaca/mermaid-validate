// Public API exports

export { diagnoseError } from "./diagnostics.js";
export type {
	DiagnosticError,
	FileValidationResult,
	MermaidBlock,
	ValidationResult,
} from "./validator.js";
export {
	DEFAULT_FENCES,
	extractMermaidBlocks,
	validateDiagram,
	validateFile,
	validateMmdFile,
} from "./validator.js";
