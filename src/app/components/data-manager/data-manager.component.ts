import { Component, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { DataImportService } from '../../services/data-import.service';
import { AppInitService } from '../../services/app-init.service';
import { BuildImportExportService } from '../../services/build-import-export.service';

@Component({
  selector: 'app-data-manager',
  imports: [FormsModule],
  templateUrl: './data-manager.component.html',
  styleUrls: ['./data-manager.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DataManagerComponent {
  private readonly dataImportService = inject(DataImportService);
  private readonly appInitService = inject(AppInitService);
  private readonly buildImportExportService = inject(BuildImportExportService);
  private readonly cdr = inject(ChangeDetectorRef);

  isLoading = false;
  message = '';
  messageType: 'success' | 'error' | 'info' = 'info';
  selectedFile: File | null = null;
  replaceExisting = false;

  async reloadReferenceData() {
    if (confirm('This will reload all reference data (agents, W-Engines) from assets. Continue?')) {
      this.isLoading = true;
      this.cdr.markForCheck();
      this.setMessage('Reloading reference data from assets folder...', 'info');

      try {
        await this.appInitService.reloadReferenceData();
        this.setMessage('Reference data reloaded successfully', 'success');
      } catch (error) {
        console.error('Reload error:', error);
        this.setMessage('Error reloading reference data. Check console for details.', 'error');
      } finally {
        this.isLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  async clearUserData() {
    if (
      confirm(
        'Delete all your user data: builds, disc inventory, loadouts, upgrade plans, share image settings, and UID history? Game data is kept. This cannot be undone!',
      )
    ) {
      this.isLoading = true;
      this.cdr.markForCheck();
      this.setMessage('Clearing user data...', 'info');

      try {
        await this.buildImportExportService.clearUserData();
        this.setMessage('User data cleared successfully', 'success');
      } catch (error) {
        console.error('Clear error:', error);
        this.setMessage('Error clearing user data. Check console for details.', 'error');
      } finally {
        this.isLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  async clearReferenceData() {
    if (
      confirm('Are you sure you want to delete reference data (agents, W-Engines)? You can re-import it from assets.')
    ) {
      this.isLoading = true;
      this.cdr.markForCheck();
      this.setMessage('Clearing reference data...', 'info');

      try {
        await this.dataImportService.clearReferenceData();
        this.setMessage('Reference data cleared successfully', 'success');
      } catch (error) {
        console.error('Clear error:', error);
        this.setMessage('Error clearing reference data. Check console for details.', 'error');
      } finally {
        this.isLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  async clearAllData() {
    if (
      confirm(
        'Delete ALL data: game data and all your user data (builds, disc inventory, loadouts, upgrade plans, share image settings, and UID history)? This cannot be undone!',
      )
    ) {
      this.isLoading = true;
      this.cdr.markForCheck();
      this.setMessage('Clearing all data...', 'info');

      try {
        await this.buildImportExportService.clearAllData();
        this.setMessage('All data cleared successfully', 'success');
      } catch (error) {
        console.error('Clear error:', error);
        this.setMessage('Error clearing data. Check console for details.', 'error');
      } finally {
        this.isLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  async exportBuilds() {
    this.isLoading = true;
    this.cdr.markForCheck();
    this.setMessage('Exporting builds, discs, and loadouts...', 'info');

    try {
      await this.buildImportExportService.downloadBuilds();
      this.setMessage('Builds, discs, and loadouts exported successfully', 'success');
    } catch (error) {
      console.error('Export error:', error);
      this.setMessage('Error exporting builds', 'error');
    } finally {
      this.isLoading = false;
      this.cdr.markForCheck();
    }
  }

  onFileSelected(event: Event) {
    const input = event.target;
    if (input instanceof HTMLInputElement && input.files && input.files.length > 0) {
      this.selectedFile = input.files[0];
      this.replaceExisting = false;
    }
  }

  cancelFileSelection() {
    this.selectedFile = null;
    this.replaceExisting = false;
  }

  async importBuildsFromFile() {
    if (!this.selectedFile) {
      this.setMessage('No file selected', 'error');
      return;
    }

    this.isLoading = true;
    this.cdr.markForCheck();
    this.setMessage('Importing builds, discs, and loadouts...', 'info');

    try {
      const fileContent = await this.buildImportExportService.readFileAsText(this.selectedFile);
      const result = await this.buildImportExportService.importBuilds(fileContent, this.replaceExisting);

      if (result.success) {
        this.setMessage(result.message, 'success');
        this.selectedFile = null;
        this.replaceExisting = false;
      } else {
        this.setMessage(result.message, 'error');
      }
    } catch (error) {
      console.error('Import error:', error);
      this.setMessage('Error importing file. Check console for details.', 'error');
    } finally {
      this.isLoading = false;
      this.cdr.markForCheck();
    }
  }

  private setMessage(message: string, type: 'success' | 'error' | 'info') {
    this.message = message;
    this.messageType = type;
  }
}
