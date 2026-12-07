import type { JSX } from 'react';
import type { SkillMenuState } from './useSkillMenu.js';

interface Props {
  menu: SkillMenuState;
  providerLabel: string;
}

export function SkillMenu({ menu, providerLabel }: Props): JSX.Element {
  const { items, activeIndex, error, noSkills } = menu;
  return (
    <div className="composer-skill-popover">
      <div className="composer-skill-menu" data-testid="composer-skill-menu" role="listbox">
        {error && items.length === 0 ? (
          <p className="composer-skill-error" data-testid="composer-skill-error">
            {error}
          </p>
        ) : items.length === 0 ? (
          <p className="composer-skill-empty" data-testid="composer-skill-empty">
            {noSkills ? 'No skills in this project' : 'No matching skill'}
          </p>
        ) : (
          items.map((item, i) => (
            <button
              key={`${item.isBuiltin ? 'builtin' : 'skill'}-${item.name}`}
              type="button"
              role="option"
              aria-selected={i === activeIndex}
              ref={i === activeIndex ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              className={`composer-skill-option${i === activeIndex ? ' active' : ''}${item.isBuiltin ? ' builtin' : ''}${item.blocked ? ' blocked' : ''}`}
              aria-disabled={item.blocked || undefined}
              title={
                item.blocked
                  ? `/${item.name} is a built-in ${providerLabel} command, so this skill can't be used here`
                  : undefined
              }
              data-testid={`composer-skill-option-${item.name}`}
              // mousemove, not mouseenter: a keyboard-driven scroll under a still pointer must not steal the selection.
              onMouseMove={() => menu.setIndex(i)}
              // mousedown so completion runs before the textarea blurs.
              onMouseDown={(e) => {
                e.preventDefault();
                menu.complete(item.name, item.isBuiltin);
              }}
            >
              <span className="composer-skill-option-row">
                <span className="composer-skill-slash" aria-hidden>
                  /
                </span>
                {item.name}
              </span>
              {item.description ? (
                <span className="composer-skill-desc">{item.description}</span>
              ) : null}
            </button>
          ))
        )}
        {error && items.length > 0 ? (
          <p className="composer-skill-error" data-testid="composer-skill-error">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
