// Public API exports

export { diagnoseError } from "./diagnostics";
export type {
	DiagnosticError,
	FileValidationResult,
	MermaidBlock,
	ValidationResult,
} from "./validator";
export {
	DEFAULT_FENCES,
	extractMermaidBlocks,
	validateDiagram,
	validateFile,
	validateMmdFile,
} from "./validator";
