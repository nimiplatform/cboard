declare module 'shortid';
declare module 'lodash';
declare module 'react-redux' {
  import type * as React from 'react';
  export function connect<TStateProps = {}, TDispatchProps = {}, TOwnProps = {}>(
    mapStateToProps?: ((state: any, ownProps: TOwnProps) => TStateProps) | null,
    mapDispatchToProps?: TDispatchProps | ((dispatch: any, ownProps: TOwnProps) => TDispatchProps) | null
  ): <C extends React.ComponentType<any>>(component: C) => React.ComponentType<TOwnProps>;
  export const Provider: React.ComponentType<{ store: any; children?: React.ReactNode }>;
}

declare namespace JSX {
  interface IntrinsicElements {
    'nimi-shell': {
      'app-id'?: string;
      'access-mode'?: string;
      'surface-tone'?: string;
      id?: string;
      className?: string;
    };
    'nimi-model-pill': {
      'slot-id': string;
      id?: string;
      className?: string;
    };
  }
}
