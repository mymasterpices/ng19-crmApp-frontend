import { Component, inject, OnInit } from '@angular/core';
import {
  FormControl,
  FormGroup,
  FormsModule,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { CheckboxModule } from 'primeng/checkbox';
import { InputTextModule } from 'primeng/inputtext';
import { PasswordModule } from 'primeng/password';
import { RippleModule } from 'primeng/ripple';
import { Router } from '@angular/router';
import { FloatLabel } from 'primeng/floatlabel';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../services/auth.service';
import { CustomerCartService } from '../../services/customercart/customerCart.service';

@Component({
  selector: 'app-login',
  imports: [
    ButtonModule,
    CheckboxModule,
    InputTextModule,
    PasswordModule,
    FormsModule,
    RippleModule,
    ReactiveFormsModule,
    FloatLabel,
  ],
  templateUrl: './login.component.html',
  styleUrl: './login.component.css',
})
export class LoginComponent implements OnInit {
  private authService = inject(AuthService);
  private messageService = inject(MessageService);
  private router = inject(Router);
  private customerCart = inject(CustomerCartService);

  constructor() {}
  // login a user to the system
  loginFrom = new FormGroup({
    username: new FormControl('', Validators.required),
    password: new FormControl('', Validators.required),
  });

  natureImage = '';

  private natureImages: string[] = [
    // Forest
    'https://images.unsplash.com/photo-1441974231531-c6227db76b6e?auto=format&fit=crop&w=1600&q=85',

    // Mountain lake
    'https://images.unsplash.com/photo-1470770841072-f978cf4d019e?auto=format&fit=crop&w=1600&q=85',

    // Mountains and nature
    'https://images.unsplash.com/photo-1501785888041-af3ef285b470?auto=format&fit=crop&w=1600&q=85',

    // Sunrise landscape
    'https://images.unsplash.com/photo-1470252649378-9c29740c9fa8?auto=format&fit=crop&w=1600&q=85',

    // Green landscape
    'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=1600&q=85',

    // Forest trees
    'https://images.unsplash.com/photo-1511497584788-876760111969?auto=format&fit=crop&w=1600&q=85',
  ];

  ngOnInit(): void {
    if (this.authService.isLoggedIn()) {
      this.router.navigate([
        this.authService.getUserRole() === 'customer'
          ? '/catalogue'
          : '/overview',
      ]);
    }
    this.shuffleNatureImages();
  }

  onSubmit() {
    const loginUserInput = this.loginFrom.value;
    this.authService.login(loginUserInput).subscribe({
      next: (res: any) => {
        this.authService.setToken(res.token);

        if (this.authService.getUserRole() === 'customer') {
          this.customerCart.loadMyCart().subscribe({
            next: (items) => {
              localStorage.setItem('savedItems', JSON.stringify(items));
              this.router.navigate(['/products/catalogue']);
            },
            error: () => this.router.navigate(['/products/product-search']),
          });
        } else {
          this.router.navigate(['/overview']);
        }
        //Login message
        this.messageService.add({
          severity: 'success',
          summary: 'Success',
          detail: 'Login Successfully',
        });
      },
      error: (error: any) => {
        console.log(error);
        this.messageService.add({
          severity: 'error',
          summary: 'Error',
          detail: error.error.message,
        });
      },
    });
  }

  private shuffleNatureImages(): void {
    const images = [...this.natureImages];

    // Native JavaScript Fisher-Yates shuffle
    for (let i = images.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [images[i], images[j]] = [images[j], images[i]];
    }

    this.natureImage = images[0];
  }
}
