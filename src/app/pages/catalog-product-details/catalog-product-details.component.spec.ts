import { ComponentFixture, TestBed } from '@angular/core/testing';

import { CatalogProductDetailsComponent } from './catalog-product-details.component';

describe('CatalogProductDetailsComponent', () => {
  let component: CatalogProductDetailsComponent;
  let fixture: ComponentFixture<CatalogProductDetailsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CatalogProductDetailsComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(CatalogProductDetailsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
