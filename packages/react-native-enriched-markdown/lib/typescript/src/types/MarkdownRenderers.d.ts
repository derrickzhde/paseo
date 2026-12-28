import type { ComponentType, ComponentProps, ReactNode } from 'react';
import type { LinkPressEvent } from './events';
export interface CodeBlockRendererProps {
    /** Code content, including its original trailing whitespace. */
    code: string;
    /** Fence language, or an empty string for an unlabelled block. */
    language: string;
    /** Nothing follows the block in the document, so an unclosed fence can only be this one. */
    endsDocument: boolean;
    /** Whether the block has the line that closes its fence. An indented block has none. */
    closed: boolean;
}
export interface LinkRendererProps {
    link: LinkPressEvent;
    anchorProps: ComponentProps<'a'>;
    /** Visible plain text of the link when it contains only text/inline formatting. */
    plainText?: string;
    children: ReactNode;
}
/** A plain quote. Admonitions keep the library's own renderer. */
export interface BlockquoteRendererProps {
    blockquoteProps: ComponentProps<'blockquote'>;
    children: ReactNode;
}
export interface MathRendererProps {
    /** LaTeX math content. */
    content: string;
    /** Whether this is display mode (block) or inline mode. */
    displayMode: boolean;
}
/** Custom web components. Overrides own their styling and interactions. */
export interface MarkdownRenderers {
    blockquote?: ComponentType<BlockquoteRendererProps>;
    codeBlock?: ComponentType<CodeBlockRendererProps>;
    link?: ComponentType<LinkRendererProps>;
    math?: ComponentType<MathRendererProps>;
}
//# sourceMappingURL=MarkdownRenderers.d.ts.map