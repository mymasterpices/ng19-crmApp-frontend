import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { MessageService } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { Drawer } from 'primeng/drawer';
import { InputTextModule } from 'primeng/inputtext';

import { AuthService } from '../../services/auth.service';
import { CatalogueService } from '../../services/catalogue/catalogue.service';

/** Top bar of the customer pages, with the "My selection" drawer */
@Component({
  selector: 'app-catalogue-header',
  imports: [RouterLink, ButtonModule, Drawer, InputTextModule],
  templateUrl: './catalogue-header.component.html',
  host: { class: 'contents' }, // lets the bar stay on top while scrolling
})
export class CatalogueHeaderComponent {
  readonly cat = inject(CatalogueService);
  private auth = inject(AuthService);
  private router = inject(Router);
  private messages = inject(MessageService);

  isDark = signal(localStorage.getItem('theme') === 'dark');
  selectionOpen = signal(false);
  imageFailed = signal<Set<string>>(new Set());

  constructor() {
    this.cat.limitReached
      .pipe(takeUntilDestroyed())
      .subscribe((max) =>
        this.toast('warn', 'Limit reached', `You can select ${max} pieces.`),
      );
  }

  sendSelection() {
    if (!this.cat.selected().length || this.cat.sending()) return;
    this.cat.sendSelection().subscribe({
      next: () =>
        this.toast(
          'success',
          'Selection sent',
          'Our team will contact you soon.',
        ),
      error: (err) =>
        this.toast(
          'error',
          'Not sent',
          err?.error?.message ||
            'Could not send your selection. Please try again.',
        ),
    });
  }

  searchTag(input: HTMLInputElement) {
    const code = input.value.trim().toUpperCase();
    if (!code) return;
    input.value = '';
    input.blur(); // closes the phone keyboard
    this.router.navigate(['/catalogue', code]);
  }

  onImageError(code: string) {
    this.imageFailed.update((s) => new Set(s).add(code));
  }

  toggleTheme() {
    const dark = !this.isDark();
    this.isDark.set(dark);
    document.documentElement.classList.toggle('my-app-dark', dark);
    localStorage.setItem('theme', dark ? 'dark' : 'light');
  }

  logOut() {
    this.auth.logout();
  }

  private toast(severity: string, summary: string, detail: string) {
    this.messages.add({ severity, summary, detail });
  }
}
