import {
  Component,
  computed,
  effect,
  inject,
  OnInit,
  signal,
  ViewChild,
} from '@angular/core';
import { Drawer, DrawerModule } from 'primeng/drawer';
import { ButtonModule } from 'primeng/button';
import { AvatarModule } from 'primeng/avatar';
import { InputTextModule } from 'primeng/inputtext';
import {
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
} from '@angular/router';
import { MenuItem } from 'primeng/api';
import { MenubarModule } from 'primeng/menubar';
import { MenuModule } from 'primeng/menu';
import { BadgeModule } from 'primeng/badge';
import { CommonModule, NgClass, TitleCasePipe } from '@angular/common';
import {
  FormControl,
  FormGroup,
  FormsModule,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { AuthService } from '../../services/auth.service';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { PopoverModule } from 'primeng/popover';
import { CardModule } from 'primeng/card';
import { MobileFooterComponent } from '../mobile-footer/mobile-footer.component';
import { Tooltip } from 'primeng/tooltip';
import { ChatWidgetComponent } from '../chat-widget/chat-widget.component';
import { NotificationsComponent } from '../notifications/notifications.component';

const SIDEBAR_KEY = 'sidebar-open';

@Component({
  selector: 'app-admin',
  imports: [
    DrawerModule,
    ButtonModule,
    AvatarModule,
    MenubarModule,
    InputTextModule,
    MenuModule,
    BadgeModule,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    TitleCasePipe,
    CardModule,
    ReactiveFormsModule,
    ToggleSwitchModule,
    PopoverModule,
    CommonModule,
    NgClass,
    FormsModule,
    MobileFooterComponent,
    Tooltip,
    ChatWidgetComponent,
    NotificationsComponent,
  ],
  templateUrl: './admin.component.html',
  styleUrl: './admin.component.css',
})
export class AdminComponent implements OnInit {
  @ViewChild('drawerRef') drawerRef!: Drawer;

  isDark = signal<boolean>(false);

  openNotifyBadge = signal(false);
  unread = signal(0);

  badge = computed(() => {
    const n = this.unread();
    return n > 9 ? '9+' : n > 0 ? String(n) : undefined; // undefined hides the badge
  });

  /** Username "Sales" sees only Product Search, Image Search and Videos */
  get isSalesUser(): boolean {
    return (this.userName ?? '').trim().toLowerCase() === 'sales';
  }

  /** Sidebar visibility; remembered across reloads. Defaults to open. */
  sidebarOpen = signal<boolean>(this.readSidebar());
  openNotify: boolean = false;

  menuStates: Record<string, boolean> = {};
  //showchatwindow
  chatDrawer: boolean = false;

  private router = inject(Router);
  private authService = inject(AuthService); // ✅ single service

  items: MenuItem[] | undefined;
  visible: boolean = false;
  drawerNavigation: boolean = false;

  // ✅ Getters — always decoded fresh from token, never stale
  get userName(): string {
    return this.authService.getUserName();
  }

  get userRole(): string {
    return this.authService.getUserRole();
  }

  get userId(): string {
    return this.authService.getUserId();
  }

  constructor() {
    const savedTheme = localStorage.getItem('theme') === 'dark';
    this.isDark.set(savedTheme);
    effect(() => {
      const dark = this.isDark();
      document.documentElement.classList.toggle('my-app-dark', dark);
      localStorage.setItem('theme', dark ? 'dark' : 'light');
    });

    // Remember the sidebar state across reloads
    effect(() => {
      const open = this.sidebarOpen();
      try {
        localStorage.setItem(SIDEBAR_KEY, open ? 'open' : 'closed');
      } catch {
        /* storage unavailable – ignore */
      }
    });
  }

  ngOnInit() {
    // ✅ Nothing user-related here anymore
  }

  private readSidebar(): boolean {
    try {
      return localStorage.getItem(SIDEBAR_KEY) !== 'closed';
    } catch {
      return false;
    }
  }

  toggleSidebar() {
    this.sidebarOpen.update((v) => !v);
  }

  toggleMenu(menu: string) {
    this.menuStates[menu] = !this.menuStates[menu];
  }

  isOpen(menu: string): boolean {
    return !!this.menuStates[menu];
  }

  toggleDarkMode() {
    this.isDark.update((v) => !v);
  }

  closeDrawer() {
    this.visible = false;
  }

  logOut() {
    return this.authService.logout();
  }

  /** First page of each role. Back is hidden here. */
  get homePage(): string {
    if (this.userRole === 'karigar') return '/karigar/karigar-dashboard';
    if (this.userRole === 'customer' || this.isSalesUser)
      return '/products/product-search';
    return '/overview';
  }

  get showBack(): boolean {
    const page = this.router.url.split('?')[0];
    return page !== this.homePage && page !== '/overview';
  }

  /** Previous page. If this page was opened directly, go to the first page. */
  goBack() {
    if ((window.history.state?.navigationId ?? 1) > 1) {
      this.authService.goBack();
    } else {
      this.router.navigateByUrl(this.homePage);
    }
  }

  searchForm = new FormGroup({
    searchTerm: new FormControl('', [
      Validators.required,
      Validators.minLength(3),
    ]),
  });

  searchCustomer() {
    if (this.searchForm.valid) {
      const searchTerm = this.searchForm.value.searchTerm;
      this.router.navigate(['search', searchTerm]);
      this.searchForm.reset();
    } else {
      console.error('Search form is invalid');
    }
  }
}
