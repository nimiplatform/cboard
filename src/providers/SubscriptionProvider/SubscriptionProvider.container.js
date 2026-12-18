import React, { Component } from 'react';
import PropTypes from 'prop-types';

// Remote Cboard subscription checks and PayPal/IAP hooks are disabled in Nimi.
export class SubscriptionProvider extends Component {
  static propTypes = {
    children: PropTypes.node.isRequired
  };

  render() {
    const { children } = this.props;
    return React.Children.only(children);
  }
}

export default SubscriptionProvider;
