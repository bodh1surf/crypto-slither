/**
 * Desktop controls: cursor steers (angle from screen centre, where the own
 * head is drawn), click or Space boosts, scroll zooms. Touch controls arrive
 * in phase 7.
 */
export class DesktopInput {
  angle = 0;
  private mouseBoost = false;
  private keyBoost = false;
  zoom = 1;

  constructor(el: HTMLElement) {
    el.addEventListener('mousemove', (e) => {
      const r = el.getBoundingClientRect();
      this.angle = Math.atan2(e.clientY - r.top - r.height / 2, e.clientX - r.left - r.width / 2);
    });
    el.addEventListener('mousedown', (e) => {
      if (e.button === 0) this.mouseBoost = true;
    });
    window.addEventListener('mouseup', () => {
      this.mouseBoost = false;
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space') {
        this.keyBoost = true;
        e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.keyBoost = false;
    });
    window.addEventListener('blur', () => {
      this.mouseBoost = false;
      this.keyBoost = false;
    });
    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoom = Math.min(2, Math.max(0.8, this.zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
      },
      { passive: false },
    );
  }

  get boost(): boolean {
    return this.mouseBoost || this.keyBoost;
  }
}
