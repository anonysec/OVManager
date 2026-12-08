// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import './PageHeader.css';


const PageHeader = ({
  title,
  subtitle,
  icon,
  meta,
  actions,
  className = '',
  headingLevel = 'h1',
}: { title?: any; subtitle?: any; icon?: any; meta?: any; actions?: any; className?: string; headingLevel?: 'h1' | 'h2' }) => (
  <header className={['ui-page-header', className].filter(Boolean).join(' ')}>
    {icon && <span className="ui-page-header-icon" aria-hidden="true">{icon}</span>}
    <div className="ui-page-header-text">
      {title && (headingLevel === 'h2'
        ? <h2 className="ui-page-header-title">{title}</h2>
        : <h1 className="ui-page-header-title">{title}</h1>)}
      {subtitle && <p className="ui-page-header-subtitle">{subtitle}</p>}
      {meta && <div className="ui-page-header-meta">{meta}</div>}
    </div>
    {actions && <div className="ui-page-header-actions">{actions}</div>}
  </header>
);

export default PageHeader;
