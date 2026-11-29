import { Component } from "react";

/**
 * Keeps one part of the page from taking the rest down with it.
 *
 * React removes the whole tree when a component throws while it draws. For
 * most of this page that is acceptable, because everything is built from
 * data that ships inside the bundle. A band that draws data fetched from
 * somewhere else is different: what arrives can change without this site
 * changing. Wrapped in this, such a band disappears if it throws, and the
 * page around it carries on.
 *
 * It draws nothing in place of what failed. A missing band is quieter than
 * an apology, and the bands on either side are checked to still alternate
 * in tone without it.
 */
export default class Quiet extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}
