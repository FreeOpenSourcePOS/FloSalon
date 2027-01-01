// A copy of FloSalon-Plugins/main/tax-packs, so taxes work offline. Change packs there first, then copy them here.
import type { CountryPack } from './types';
import arPack from './packs/ar.json';
import auPack from './packs/au.json';
import bePack from './packs/be.json';
import chPack from './packs/ch.json';
import cmPack from './packs/cm.json';
import coPack from './packs/co.json';
import dePack from './packs/de.json';
import dkPack from './packs/dk.json';
import dzPack from './packs/dz.json';
import egPack from './packs/eg.json';
import frPack from './packs/fr.json';
import gbPack from './packs/gb.json';
import ghPack from './packs/gh.json';
import hkPack from './packs/hk.json';
import idPack from './packs/id.json';
import inPack from './packs/in.json';
import in11Pack from './packs/in-1.1.0.json';
import in12Pack from './packs/in-1.2.0.json';
import itPack from './packs/it.json';
import jpPack from './packs/jp.json';
import kePack from './packs/ke.json';
import maPack from './packs/ma.json';
import mxPack from './packs/mx.json';
import nlPack from './packs/nl.json';
import npPack from './packs/np.json';
import nzPack from './packs/nz.json';
import phPack from './packs/ph.json';
import pkPack from './packs/pk.json';
import saPack from './packs/sa.json';
import sgPack from './packs/sg.json';
import thPack from './packs/th.json';
import trPack from './packs/tr.json';
import ugPack from './packs/ug.json';
import usPack from './packs/us.json';
import uzPack from './packs/uz.json';
import vn2027Pack from './packs/vn-2027.json';
import vnPack from './packs/vn.json';
import yePack from './packs/ye.json';
import zaPack from './packs/za.json';

export const BUNDLED_COUNTRY_PACKS = [
  arPack,
  auPack,
  bePack,
  chPack,
  cmPack,
  coPack,
  dePack,
  dkPack,
  dzPack,
  egPack,
  frPack,
  gbPack,
  ghPack,
  hkPack,
  idPack,
  inPack,
  in11Pack,
  in12Pack,
  itPack,
  jpPack,
  kePack,
  maPack,
  mxPack,
  nlPack,
  npPack,
  nzPack,
  phPack,
  pkPack,
  saPack,
  sgPack,
  thPack,
  trPack,
  ugPack,
  usPack,
  uzPack,
  vn2027Pack,
  vnPack,
  yePack,
  zaPack,
] as unknown as readonly CountryPack[];
