/*
 Copyright 2012-2015, Yahoo Inc.
 Copyrights licensed under the New BSD License. See the accompanying LICENSE file for terms.
 */
import LcovOnly from "../lcovonly/index";
import type { LcovOnlyOptions } from "../lcovonly/index";

/** options accepted by {@link TextLcov}, `file` is always the console */
export interface TextLcovOptions extends Omit<LcovOnlyOptions, "file"> {}

class TextLcov extends LcovOnly {
  constructor(opts?: TextLcovOptions) {
    super({
      ...opts,
      file: "-",
    });
  }
}

export default TextLcov;
