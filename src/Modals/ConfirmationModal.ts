import { App, Modal } from 'obsidian';
import { modalButtons } from './ModalButtons';

export class ConfirmationModal extends Modal {
  private message: string;
  private resolvePromise!: (value: boolean) => void;

  public constructor(app: App, message: string) {
    super(app);
    this.message = message;
  }

  public onOpen(): void {
    const { contentEl } = this;

    contentEl.empty();
    contentEl.addClass('vaultquery-confirmation-modal');

    contentEl.createEl('p', { text: this.message });

    const confirmButton = modalButtons(this, 'Confirm');

    confirmButton.addEventListener('click', () => {
      this.resolvePromise(true);
      this.close();
    });

    confirmButton.focus();
  }

  public onClose(): void {
    const { contentEl } = this;

    contentEl.empty();

    this.resolvePromise(false);
  }

  public async waitForConfirmation(): Promise<boolean> {
    return new Promise((resolve) => {
      this.resolvePromise = resolve;
      this.open();
    });
  }
}
