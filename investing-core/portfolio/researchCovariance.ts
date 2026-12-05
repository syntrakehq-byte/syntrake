/** Shared conditional research covariance regularization, never grants model authority. */
export function regularizeResearchCovariance(cov:number[][],n:number,diagonalShrinkageBps:number):number[][]|null{
 if(!Number.isInteger(n)||n<1||n>50||!Number.isInteger(diagonalShrinkageBps)||diagonalShrinkageBps<0||diagonalShrinkageBps>10000||cov.length!==n||cov.some((r,i)=>r.length!==n||r[i]<=1e-12||r.some((v,j)=>!Number.isFinite(v)||Math.abs(v-cov[j]?.[i])>1e-12)))return null;
 const shrink=diagonalShrinkageBps/10000;
 const matrix=cov.map((r,i)=>r.map((v,j)=>i===j?v:((v+cov[j][i])/2)*(1-shrink)));
 const lower=Array.from({length:n},()=>Array<number>(n).fill(0));
 for(let i=0;i<n;i++)for(let j=0;j<=i;j++){
  const d=matrix[i][j]-lower[i].slice(0,j).reduce((sum,v,k)=>sum+v*lower[j][k],0);
  if(i===j){if(!Number.isFinite(d)||d<=1e-14)return null;lower[i][j]=Math.sqrt(d);}
  else lower[i][j]=d/lower[j][j];
 }
 return matrix;
}
