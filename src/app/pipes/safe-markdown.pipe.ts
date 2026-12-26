import { Pipe, PipeTransform } from '@angular/core';
import { marked } from 'marked';

@Pipe({ name: 'safeMarkdown', standalone: true })
export class SafeMarkdownPipe implements PipeTransform {
  // Returns a plain string, so Angular removes scripts in [innerHTML]
  transform(value: string | null | undefined): string {
    return value
      ? (marked.parse(value, {
          async: false,
          breaks: true,
          gfm: true,
        }) as string)
      : '';
  }
}
